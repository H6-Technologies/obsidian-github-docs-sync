import { App, TFile, TFolder, normalizePath } from "obsidian";
import { GitHubClient, UploadFile, gitBlobSha } from "./github";

export type SyncMode = "pull" | "push" | "sync";

export interface SyncSettings {
	owner: string;
	repo: string;
	branch: string;
	remoteFolder: string;
	localFolder: string;
	token: string;
}

/** Remembers, per file, the fingerprint both sides agreed on at the last sync. */
export type SyncState = Record<string, string>;

export interface SyncResult {
	downloaded: string[];
	uploaded: string[];
	conflicts: string[];
	skipped: string[];
}

const CONFLICT_MARK = " (GitHub conflict)";

export function cleanFolder(path: string): string {
	return path.trim().replace(/^\/+|\/+$/g, "");
}

/** Hidden files (like .gitkeep) and conflict copies are never synced. */
function isIgnored(relPath: string): boolean {
	return relPath.split("/").some((part) => part.startsWith(".")) || relPath.includes(CONFLICT_MARK);
}

function conflictPath(localPath: string): string {
	const slash = localPath.lastIndexOf("/");
	const dot = localPath.lastIndexOf(".");
	if (dot > slash + 1) return localPath.slice(0, dot) + CONFLICT_MARK + localPath.slice(dot);
	return localPath + CONFLICT_MARK;
}

export class SyncEngine {
	constructor(private app: App, private settings: SyncSettings, private state: SyncState) {}

	async run(mode: SyncMode, onProgress: (msg: string) => void): Promise<SyncResult> {
		const s = this.settings;
		const remoteFolder = cleanFolder(s.remoteFolder);
		const localFolder = cleanFolder(s.localFolder);
		if (!localFolder) throw new Error("Choose a vault folder in the plugin settings.");

		const gh = new GitHubClient(s.token, s.owner.trim(), s.repo.trim(), s.branch.trim() || "main");
		const result: SyncResult = { downloaded: [], uploaded: [], conflicts: [], skipped: [] };

		onProgress("Checking GitHub…");
		const head = await gh.getHeadCommit();
		const remotePrefix = remoteFolder ? remoteFolder + "/" : "";
		const remote = new Map<string, string>();
		for (const f of await gh.listFiles(head.treeSha, remoteFolder)) {
			const rel = f.path.slice(remotePrefix.length);
			if (!isIgnored(rel)) remote.set(rel, f.sha);
		}

		onProgress("Reading your vault…");
		const local = new Map<string, { file: TFile; sha: string; data: ArrayBuffer }>();
		const root = this.app.vault.getAbstractFileByPath(localFolder);
		if (root instanceof TFolder) {
			for (const file of this.app.vault.getFiles()) {
				if (!file.path.startsWith(localFolder + "/")) continue;
				const rel = file.path.slice(localFolder.length + 1);
				if (isIgnored(rel)) continue;
				const data = await this.app.vault.readBinary(file);
				local.set(rel, { file, data, sha: await gitBlobSha(data) });
			}
		}

		const toUpload: { rel: string; sha: string; upload: UploadFile }[] = [];
		const allPaths = new Set<string>([...remote.keys(), ...local.keys()]);

		for (const rel of allPaths) {
			const r = remote.get(rel);
			const l = local.get(rel);
			const base = this.state[rel];
			const localPath = normalizePath(`${localFolder}/${rel}`);
			const remotePath = remotePrefix + rel;

			// Already identical on both sides.
			if (r && l && r === l.sha) {
				this.state[rel] = r;
				continue;
			}

			// Decide which side has new changes.
			let action: "download" | "upload" | "conflict";
			if (r && !l) action = "download"; // new on GitHub (or deleted locally: we never delete, so it comes back)
			else if (l && !r) action = "upload"; // new in vault
			else {
				const remoteChanged = r !== base;
				const localChanged = l!.sha !== base;
				if (remoteChanged && !localChanged) action = "download";
				else if (localChanged && !remoteChanged) action = "upload";
				else action = "conflict"; // both changed, or first sync with different content
			}

			if (action === "download" && mode === "push") {
				result.skipped.push(rel);
				continue;
			}
			if (action === "upload" && mode === "pull") {
				result.skipped.push(rel);
				continue;
			}

			if (action === "download") {
				onProgress(`Downloading ${rel}`);
				await this.writeFile(localPath, await gh.downloadBlob(r!));
				this.state[rel] = r!;
				result.downloaded.push(rel);
			} else if (action === "upload") {
				toUpload.push({ rel, sha: l!.sha, upload: { path: remotePath, content: l!.data } });
			} else {
				// Keep the vault version; save GitHub's version next to it so nothing is lost.
				onProgress(`Conflict in ${rel}`);
				await this.writeFile(conflictPath(localPath), await gh.downloadBlob(r!));
				this.state[rel] = r!; // next sync will upload your version unless you change things
				result.conflicts.push(rel);
			}
		}

		if (toUpload.length > 0) {
			onProgress(`Uploading ${toUpload.length} file(s)…`);
			const names = toUpload.map((u) => u.rel);
			const message =
				names.length === 1
					? `Update ${names[0]} from Obsidian`
					: `Update ${names.length} files from Obsidian\n\n${names.map((n) => `- ${n}`).join("\n")}`;
			await gh.commitFiles(
				toUpload.map((u) => u.upload),
				message,
				head
			);
			for (const u of toUpload) {
				this.state[u.rel] = u.sha;
				result.uploaded.push(u.rel);
			}
		}

		return result;
	}

	private async writeFile(path: string, data: ArrayBuffer): Promise<void> {
		const existing = this.app.vault.getAbstractFileByPath(path);
		if (existing instanceof TFile) {
			await this.app.vault.modifyBinary(existing, data);
			return;
		}
		await this.ensureFolder(path.slice(0, path.lastIndexOf("/")));
		await this.app.vault.createBinary(path, data);
	}

	private async ensureFolder(folder: string): Promise<void> {
		if (!folder) return;
		let current = "";
		for (const part of folder.split("/")) {
			current = current ? `${current}/${part}` : part;
			if (!this.app.vault.getAbstractFileByPath(current)) {
				await this.app.vault.createFolder(current);
			}
		}
	}
}
