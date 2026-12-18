import { App, Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import { GitHubClient } from "./github";
import { SyncEngine, SyncMode, SyncResult, SyncState, cleanFolder } from "./sync";

interface PluginSettings {
	token: string;
	owner: string;
	repo: string;
	branch: string;
	remoteFolder: string;
	localFolder: string;
	autoSyncMinutes: number;
	syncOnStartup: boolean;
}

const DEFAULT_SETTINGS: PluginSettings = {
	token: "",
	owner: "",
	repo: "",
	branch: "main",
	remoteFolder: "docs",
	localFolder: "GitHub Docs",
	autoSyncMinutes: 0,
	syncOnStartup: false,
};

interface StoredData {
	settings: PluginSettings;
	/** Which connection the sync state belongs to; reset if the user changes repo/folders. */
	stateKey: string;
	state: SyncState;
}

export default class GitHubDocsSyncPlugin extends Plugin {
	settings: PluginSettings = { ...DEFAULT_SETTINGS };
	private state: SyncState = {};
	private stateKey = "";
	private syncing = false;
	private statusBar!: HTMLElement;
	private autoSyncTimer: number | null = null;

	async onload() {
		await this.loadAll();

		this.statusBar = this.addStatusBarItem();
		this.setStatus("GitHub: idle");

		this.addRibbonIcon("github", "Sync with GitHub", () => this.runSync("sync"));

		this.addCommand({ id: "sync", name: "Sync now (download and upload)", callback: () => this.runSync("sync") });
		this.addCommand({ id: "pull", name: "Download changes from GitHub", callback: () => this.runSync("pull") });
		this.addCommand({ id: "push", name: "Upload changes to GitHub", callback: () => this.runSync("push") });

		this.addSettingTab(new GitHubDocsSyncSettingTab(this.app, this));

		this.app.workspace.onLayoutReady(() => {
			if (this.settings.syncOnStartup && this.isConfigured()) this.runSync("sync", true);
		});
		this.restartAutoSync();
	}

	isConfigured(): boolean {
		const s = this.settings;
		return !!(s.token && s.owner && s.repo && cleanFolder(s.localFolder));
	}

	private connectionKey(): string {
		const s = this.settings;
		return [s.owner, s.repo, s.branch, cleanFolder(s.remoteFolder), cleanFolder(s.localFolder)]
			.map((v) => v.trim().toLowerCase())
			.join("|");
	}

	async runSync(mode: SyncMode, quiet = false) {
		if (this.syncing) {
			if (!quiet) new Notice("A GitHub sync is already running.");
			return;
		}
		if (!this.isConfigured()) {
			new Notice("GitHub Docs Sync: fill in your token, owner, repository and vault folder in Settings first.");
			return;
		}

		// If the user pointed the plugin somewhere new, forget the old sync history.
		if (this.stateKey !== this.connectionKey()) {
			this.state = {};
			this.stateKey = this.connectionKey();
		}

		this.syncing = true;
		try {
			const engine = new SyncEngine(this.app, this.settings, this.state);
			const result = await engine.run(mode, (msg) => this.setStatus(`GitHub: ${msg}`));
			await this.saveAll();
			this.report(result, quiet);
			this.setStatus(`GitHub: synced ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
		} catch (e) {
			await this.saveAll();
			const msg = e instanceof Error ? e.message : String(e);
			console.error("GitHub Docs Sync failed", e);
			new Notice(`GitHub sync failed: ${msg}`, 10000);
			this.setStatus("GitHub: sync failed");
		} finally {
			this.syncing = false;
		}
	}

	private report(r: SyncResult, quiet: boolean) {
		if (r.conflicts.length > 0) {
			new Notice(
				`GitHub: ${r.conflicts.length} file(s) changed in both places. Your version was kept and GitHub's was saved as a "(GitHub conflict)" copy next to it:\n` +
					r.conflicts.join("\n") +
					"\nMerge what you need, then delete the copy. The next sync uploads your version.",
				0
			);
		}
		const parts: string[] = [];
		if (r.downloaded.length) parts.push(`${r.downloaded.length} downloaded`);
		if (r.uploaded.length) parts.push(`${r.uploaded.length} uploaded`);
		if (r.skipped.length) parts.push(`${r.skipped.length} waiting for the other direction`);
		if (parts.length) new Notice(`GitHub: ${parts.join(", ")}.`);
		else if (!quiet && r.conflicts.length === 0) new Notice("GitHub: everything is already up to date.");
	}

	private setStatus(text: string) {
		this.statusBar?.setText(text);
	}

	restartAutoSync() {
		if (this.autoSyncTimer !== null) {
			window.clearInterval(this.autoSyncTimer);
			this.autoSyncTimer = null;
		}
		const minutes = this.settings.autoSyncMinutes;
		if (minutes > 0) {
			this.autoSyncTimer = window.setInterval(() => this.runSync("sync", true), minutes * 60 * 1000);
			this.registerInterval(this.autoSyncTimer);
		}
	}

	async loadAll() {
		const data = ((await this.loadData()) ?? {}) as Partial<StoredData>;
		this.settings = { ...DEFAULT_SETTINGS, ...(data.settings ?? {}) };
		this.state = data.state ?? {};
		this.stateKey = data.stateKey ?? this.connectionKey();
	}

	async saveAll() {
		const data: StoredData = { settings: this.settings, stateKey: this.stateKey, state: this.state };
		await this.saveData(data);
	}
}

class GitHubDocsSyncSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: GitHubDocsSyncPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const s = this.plugin.settings;
		containerEl.empty();

		containerEl.createEl("h2", { text: "GitHub connection" });

		new Setting(containerEl)
			.setName("Personal access token")
			.setDesc(
				'Create a "fine-grained" token on GitHub (Settings → Developer settings → Personal access tokens) with access to this one repository and "Contents: Read and write" permission. It is stored in this vault\'s plugin data, so don\'t sync your .obsidian folder publicly.'
			)
			.addText((t) => {
				t.inputEl.type = "password";
				t.setPlaceholder("github_pat_…")
					.setValue(s.token)
					.onChange(async (v) => {
						s.token = v.trim();
						await this.plugin.saveAll();
					});
			});

		new Setting(containerEl)
			.setName("Repository owner")
			.setDesc("Your GitHub username or organization, e.g. octocat")
			.addText((t) =>
				t.setValue(s.owner).onChange(async (v) => {
					s.owner = v.trim();
					await this.plugin.saveAll();
				})
			);

		new Setting(containerEl)
			.setName("Repository name")
			.setDesc("e.g. my-project")
			.addText((t) =>
				t.setValue(s.repo).onChange(async (v) => {
					s.repo = v.trim();
					await this.plugin.saveAll();
				})
			);

		new Setting(containerEl)
			.setName("Branch")
			.addText((t) =>
				t.setPlaceholder("main").setValue(s.branch).onChange(async (v) => {
					s.branch = v.trim() || "main";
					await this.plugin.saveAll();
				})
			);

		new Setting(containerEl)
			.setName("Folder in the repository")
			.setDesc('The documents folder on GitHub, e.g. "docs". Leave empty for the whole repository.')
			.addText((t) =>
				t.setPlaceholder("docs").setValue(s.remoteFolder).onChange(async (v) => {
					s.remoteFolder = cleanFolder(v);
					await this.plugin.saveAll();
				})
			);

		new Setting(containerEl)
			.setName("Folder in your vault")
			.setDesc("Where the documents live in Obsidian. It is created on the first sync.")
			.addText((t) =>
				t.setPlaceholder("GitHub Docs").setValue(s.localFolder).onChange(async (v) => {
					s.localFolder = cleanFolder(v);
					await this.plugin.saveAll();
				})
			);

		new Setting(containerEl)
			.setName("Test connection")
			.setDesc("Checks the token, repository and branch without changing anything.")
			.addButton((b) =>
				b.setButtonText("Test").onClick(async () => {
					b.setDisabled(true).setButtonText("Testing…");
					try {
						const gh = new GitHubClient(s.token, s.owner, s.repo, s.branch || "main");
						new Notice(await gh.testConnection(), 8000);
					} catch (e) {
						new Notice(`Connection failed: ${e instanceof Error ? e.message : e}`, 10000);
					} finally {
						b.setDisabled(false).setButtonText("Test");
					}
				})
			);

		containerEl.createEl("h2", { text: "Automatic sync" });

		new Setting(containerEl)
			.setName("Sync every … minutes")
			.setDesc("0 turns automatic sync off. You can always sync with the GitHub icon in the left ribbon.")
			.addText((t) => {
				t.inputEl.type = "number";
				t.inputEl.min = "0";
				t.setValue(String(s.autoSyncMinutes)).onChange(async (v) => {
					const n = Math.max(0, Math.floor(Number(v) || 0));
					s.autoSyncMinutes = n;
					await this.plugin.saveAll();
					this.plugin.restartAutoSync();
				});
			});

		new Setting(containerEl)
			.setName("Sync when Obsidian starts")
			.addToggle((t) =>
				t.setValue(s.syncOnStartup).onChange(async (v) => {
					s.syncOnStartup = v;
					await this.plugin.saveAll();
				})
			);
	}
}
