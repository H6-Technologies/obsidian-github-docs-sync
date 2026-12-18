import { arrayBufferToBase64, base64ToArrayBuffer, requestUrl } from "obsidian";

/** A file that exists in the GitHub repository. */
export interface RemoteFile {
	/** Full path inside the repository, e.g. "docs/guide/intro.md". */
	path: string;
	/** Git's fingerprint of the file's content. */
	sha: string;
}

export class GitHubError extends Error {
	constructor(public status: number, message: string) {
		super(message);
	}
}

/** A file to upload in one commit. */
export interface UploadFile {
	path: string;
	content: ArrayBuffer;
}

/**
 * Small wrapper around the GitHub REST API.
 * Uses Obsidian's requestUrl so it works on desktop and mobile.
 */
export class GitHubClient {
	constructor(
		private token: string,
		private owner: string,
		private repo: string,
		private branch: string
	) {}

	private get repoPath(): string {
		return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
	}

	private async request(method: string, path: string, body?: unknown): Promise<any> {
		const res = await requestUrl({
			url: `https://api.github.com${path}`,
			method,
			headers: {
				Accept: "application/vnd.github+json",
				Authorization: `Bearer ${this.token}`,
				"X-GitHub-Api-Version": "2022-11-28",
			},
			contentType: "application/json",
			body: body === undefined ? undefined : JSON.stringify(body),
			throw: false,
		});

		if (res.status >= 400) {
			let detail = "";
			try {
				detail = res.json?.message ?? "";
			} catch {
				/* body was not JSON */
			}
			throw new GitHubError(res.status, friendlyError(res.status, detail));
		}
		return res.status === 204 ? null : res.json;
	}

	/** Checks the token and repository; returns a short description. */
	async testConnection(): Promise<string> {
		const repo = await this.request("GET", this.repoPath);
		await this.getHeadCommit();
		const canPush = repo.permissions?.push ? "read & write" : "read-only";
		return `Connected to ${repo.full_name} (branch "${this.branch}", ${canPush} access).`;
	}

	/** Latest commit on the branch and the tree (folder snapshot) it points to. */
	async getHeadCommit(): Promise<{ commitSha: string; treeSha: string }> {
		let ref: any;
		try {
			ref = await this.request(
				"GET",
				`${this.repoPath}/git/ref/heads/${encodeURIComponent(this.branch)}`
			);
		} catch (e) {
			if (e instanceof GitHubError && (e.status === 404 || e.status === 409)) {
				throw new GitHubError(
					e.status,
					`Branch "${this.branch}" was not found. If the repository is brand new and empty, add a README on GitHub first.`
				);
			}
			throw e;
		}
		const commitSha: string = ref.object.sha;
		const commit = await this.request("GET", `${this.repoPath}/git/commits/${commitSha}`);
		return { commitSha, treeSha: commit.tree.sha };
	}

	/** Lists every file under `folder` (or the whole repo if folder is ""). */
	async listFiles(treeSha: string, folder: string): Promise<RemoteFile[]> {
		const tree = await this.request(
			"GET",
			`${this.repoPath}/git/trees/${treeSha}?recursive=1`
		);
		if (tree.truncated) {
			throw new Error(
				"This repository is too large to list in one request. Point the plugin at a smaller folder or repository."
			);
		}
		const prefix = folder ? folder + "/" : "";
		return (tree.tree as any[])
			.filter((item) => item.type === "blob" && item.path.startsWith(prefix))
			.map((item) => ({ path: item.path, sha: item.sha }));
	}

	/** Downloads one file's content by its sha. */
	async downloadBlob(sha: string): Promise<ArrayBuffer> {
		const blob = await this.request("GET", `${this.repoPath}/git/blobs/${sha}`);
		return base64ToArrayBuffer((blob.content as string).replace(/\n/g, ""));
	}

	/**
	 * Uploads several files as a single commit on the branch.
	 * Fails safely (nothing is changed) if someone else pushed in the meantime.
	 */
	async commitFiles(
		files: UploadFile[],
		message: string,
		parent: { commitSha: string; treeSha: string }
	): Promise<string> {
		const entries = [];
		for (const file of files) {
			const blob = await this.request("POST", `${this.repoPath}/git/blobs`, {
				content: arrayBufferToBase64(file.content),
				encoding: "base64",
			});
			entries.push({ path: file.path, mode: "100644", type: "blob", sha: blob.sha });
		}

		const tree = await this.request("POST", `${this.repoPath}/git/trees`, {
			base_tree: parent.treeSha,
			tree: entries,
		});
		const commit = await this.request("POST", `${this.repoPath}/git/commits`, {
			message,
			tree: tree.sha,
			parents: [parent.commitSha],
		});
		try {
			await this.request(
				"PATCH",
				`${this.repoPath}/git/refs/heads/${encodeURIComponent(this.branch)}`,
				{ sha: commit.sha, force: false }
			);
		} catch (e) {
			if (e instanceof GitHubError && e.status === 422) {
				throw new GitHubError(
					422,
					"GitHub changed while uploading (someone else pushed). Nothing was overwritten — run Sync again."
				);
			}
			throw e;
		}
		return commit.sha;
	}
}

function friendlyError(status: number, detail: string): string {
	switch (status) {
		case 401:
			return "GitHub rejected the token. Check that it is pasted correctly and has not expired.";
		case 403:
			return `GitHub refused access (${detail || "forbidden"}). The token may lack "Contents: read and write" permission, or you hit the rate limit.`;
		case 404:
			return "Repository not found. Check the owner and repository name, and that your token can see this repository.";
		default:
			return `GitHub error ${status}: ${detail || "unknown error"}`;
	}
}

/**
 * Computes the same fingerprint (sha) Git uses for a file.
 * This lets us tell whether a local file differs from GitHub without downloading it.
 */
export async function gitBlobSha(content: ArrayBuffer): Promise<string> {
	const header = new TextEncoder().encode(`blob ${content.byteLength}\0`);
	const full = new Uint8Array(header.byteLength + content.byteLength);
	full.set(header, 0);
	full.set(new Uint8Array(content), header.byteLength);
	const hash = await crypto.subtle.digest("SHA-1", full);
	return Array.from(new Uint8Array(hash))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}
