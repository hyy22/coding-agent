import { execFile } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { CodeContextSummary, CommandResult, FilePatch } from "../types.js";

const execFileAsync = promisify(execFile);

const MAX_TEXT = 30_000;

export class Workspace {
  constructor(
    readonly root: string,
    readonly commandTimeoutMs: number,
  ) {}

  resolveInside(relativePath: string): string {
    const resolved = path.resolve(this.root, relativePath);
    const rootWithSep = this.root.endsWith(path.sep) ? this.root : `${this.root}${path.sep}`;
    if (resolved !== this.root && !resolved.startsWith(rootWithSep)) {
      throw new Error(`Path escapes workspace: ${relativePath}`);
    }
    return resolved;
  }

  async collectContext(): Promise<CodeContextSummary> {
    const structure = await this.listTree(3);
    const packageJson = await this.readOptional("package.json");
    const tsconfig = await this.readOptional("tsconfig.json");
    const projectRules = (
      await Promise.all([
        this.readOptional("AGENTS.md"),
        this.readOptional(".cursorrules"),
        this.readOptional(".github/copilot-instructions.md"),
      ])
    ).filter(Boolean);

    const commands = this.detectCommands(packageJson);
    const gitDiff = await this.gitDiff();
    const languages = this.detectLanguages(structure, packageJson, tsconfig);

    return {
      projectType: this.detectProjectType(packageJson, tsconfig),
      languages,
      packageManager: await this.detectPackageManager(),
      structure,
      projectRules,
      commands,
      entryFiles: structure.filter((file) =>
        /(^src\/(index|main|cli|agent|graph)\.ts$)|(^index\.(ts|js)$)|(^package\.json$)/.test(
          normalizePath(file),
        ),
      ),
      relevantModules: structure.filter((file) =>
        /^(src|lib|app|packages)\//.test(normalizePath(file)),
      ),
      gitDiff,
    };
  }

  async applyFilePatches(
    patches: FilePatch[],
    allowedFiles: string[],
    forbiddenFiles: string[],
  ): Promise<string[]> {
    const changed: string[] = [];
    for (const patch of patches) {
      this.assertAllowed(patch.path, allowedFiles);
      this.assertNotForbidden(patch.path, forbiddenFiles);
      const absolute = this.resolveInside(patch.path);
      await fs.mkdir(path.dirname(absolute), { recursive: true });
      const previous = existsSync(absolute) ? await fs.readFile(absolute, "utf8") : undefined;
      if (previous !== patch.content) {
        await fs.writeFile(absolute, patch.content, "utf8");
        changed.push(normalizePath(patch.path));
      }
    }
    return changed;
  }

  async runCommand(command: string): Promise<CommandResult> {
    if (!this.isCommandSafe(command)) {
      return {
        command,
        exitCode: 2,
        stdout: "",
        stderr: "Refusing to execute command with destructive or shell-control syntax.",
        timedOut: false,
      };
    }

    const [rawCmd, ...rawArgs] = splitCommand(command);
    const { cmd, args } = resolveExecutable(rawCmd, rawArgs);
    if (!cmd) {
      return {
        command,
        exitCode: 2,
        stdout: "",
        stderr: "Empty command.",
        timedOut: false,
      };
    }

    try {
      const result = await execFileAsync(cmd, args, {
        cwd: this.root,
        timeout: this.commandTimeoutMs,
        windowsHide: true,
        maxBuffer: 1024 * 1024 * 4,
      });
      return {
        command,
        exitCode: 0,
        stdout: trimText(result.stdout),
        stderr: trimText(result.stderr),
        timedOut: false,
      };
    } catch (error) {
      const err = error as NodeJS.ErrnoException & {
        stdout?: string;
        stderr?: string;
        code?: number | string;
        killed?: boolean;
      };
      return {
        command,
        exitCode: typeof err.code === "number" ? err.code : 1,
        stdout: trimText(err.stdout ?? ""),
        stderr: trimText(err.stderr || err.message || ""),
        timedOut: Boolean(err.killed),
      };
    }
  }

  async runCommands(commands: string[]): Promise<CommandResult[]> {
    const results: CommandResult[] = [];
    for (const command of commands) {
      results.push(await this.runCommand(command));
    }
    return results;
  }

  async changedFiles(): Promise<string[]> {
    const result = await this.runGit(["diff", "--name-only"]);
    return result
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map(normalizePath);
  }

  async diffForFiles(files: string[]): Promise<string> {
    if (files.length === 0) {
      return "";
    }
    const result = await this.runGit(["diff", "--", ...files]);
    return trimText(result, 50_000);
  }

  private async listTree(maxDepth: number): Promise<string[]> {
    const result: string[] = [];
    const ignored = new Set([
      ".git",
      "node_modules",
      "dist",
      "build",
      ".next",
      ".turbo",
      ".coding-agent",
    ]);

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > maxDepth) {
        return;
      }
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (ignored.has(entry.name)) {
          continue;
        }
        const absolute = path.join(dir, entry.name);
        const relative = normalizePath(path.relative(this.root, absolute));
        result.push(entry.isDirectory() ? `${relative}/` : relative);
        if (entry.isDirectory()) {
          await walk(absolute, depth + 1);
        }
      }
    };

    await walk(this.root, 0);
    return result.slice(0, 250);
  }

  private async readOptional(relativePath: string): Promise<string> {
    const absolute = this.resolveInside(relativePath);
    if (!existsSync(absolute)) {
      return "";
    }
    const stat = await fs.stat(absolute);
    if (!stat.isFile() || stat.size > 200_000) {
      return "";
    }
    return trimText(await fs.readFile(absolute, "utf8"));
  }

  private detectCommands(packageJson: string): CodeContextSummary["commands"] {
    if (!packageJson) {
      return {};
    }
    try {
      const pkg = JSON.parse(packageJson) as { scripts?: Record<string, string> };
      const scripts = pkg.scripts ?? {};
      const runner = this.packageRunner();
      return {
        typecheck: scripts.typecheck ? `${runner} run typecheck` : undefined,
        test: scripts.test ? `${runner} test` : undefined,
        build: scripts.build ? `${runner} run build` : undefined,
        lint: scripts.lint ? `${runner} run lint` : undefined,
      };
    } catch {
      return {};
    }
  }

  private detectProjectType(packageJson: string, tsconfig: string): string {
    if (packageJson && tsconfig) {
      return "TypeScript Node.js";
    }
    if (packageJson) {
      return "Node.js";
    }
    return "unknown";
  }

  private detectLanguages(structure: string[], packageJson: string, tsconfig: string): string[] {
    const languages = new Set<string>();
    if (tsconfig || structure.some((file) => file.endsWith(".ts"))) {
      languages.add("TypeScript");
    }
    if (packageJson || structure.some((file) => file.endsWith(".js"))) {
      languages.add("JavaScript");
    }
    if (structure.some((file) => file.endsWith(".py"))) {
      languages.add("Python");
    }
    return [...languages];
  }

  private async detectPackageManager(): Promise<string | undefined> {
    if (existsSync(this.resolveInside("pnpm-lock.yaml"))) return "pnpm";
    if (existsSync(this.resolveInside("yarn.lock"))) return "yarn";
    if (existsSync(this.resolveInside("package-lock.json"))) return "npm";
    if (existsSync(this.resolveInside("package.json"))) return "npm";
    return undefined;
  }

  private packageRunner(): string {
    if (existsSync(this.resolveInside("pnpm-lock.yaml"))) return "pnpm";
    if (existsSync(this.resolveInside("yarn.lock"))) return "yarn";
    return "npm";
  }

  private async gitDiff(): Promise<string> {
    try {
      return trimText(await this.runGit(["diff", "--stat"]));
    } catch {
      return "";
    }
  }

  private async runGit(args: string[]): Promise<string> {
    try {
      const result = await execFileAsync("git", args, {
        cwd: this.root,
        timeout: 30_000,
        windowsHide: true,
        maxBuffer: 1024 * 1024 * 4,
      });
      return result.stdout;
    } catch (error) {
      const err = error as { stdout?: string; stderr?: string; message?: string };
      return err.stdout ?? err.stderr ?? err.message ?? "";
    }
  }

  private assertAllowed(file: string, allowedFiles: string[]): void {
    const normalized = normalizePath(file);
    if (allowedFiles.length === 0 || allowedFiles.includes("*")) {
      return;
    }
    const allowed = allowedFiles.some((pattern) => {
      const normalizedPattern = normalizePath(pattern);
      return (
        normalized === normalizedPattern ||
        (normalizedPattern.endsWith("/") && normalized.startsWith(normalizedPattern)) ||
        (normalizedPattern.endsWith("*") &&
          normalized.startsWith(normalizedPattern.slice(0, -1)))
      );
    });
    if (!allowed) {
      throw new Error(`Worker attempted to modify file outside allowed scope: ${file}`);
    }
  }

  private assertNotForbidden(file: string, forbiddenFiles: string[]): void {
    const normalized = normalizePath(file);
    const forbidden = forbiddenFiles.some((pattern) => {
      const normalizedPattern = normalizePath(pattern);
      return (
        normalized === normalizedPattern ||
        (normalizedPattern.endsWith("/") && normalized.startsWith(normalizedPattern)) ||
        (normalizedPattern.endsWith("*") &&
          normalized.startsWith(normalizedPattern.slice(0, -1)))
      );
    });
    if (forbidden) {
      throw new Error(`Worker attempted to modify forbidden file: ${file}`);
    }
  }

  private isCommandSafe(command: string): boolean {
    const lower = command.toLowerCase();
    const destructive = /\b(rm|del|erase|rd|rmdir|format|shutdown|reboot|reset)\b/.test(lower);
    const controlSyntax = /[;&|<>`]/.test(command);
    return !destructive && !controlSyntax;
  }
}

const normalizePath = (value: string): string => value.replaceAll("\\", "/");

const trimText = (value: string, max = MAX_TEXT): string =>
  value.length <= max ? value : `${value.slice(0, max)}\n...[truncated]`;

const splitCommand = (command: string): string[] => {
  const matches = command.match(/"([^"]*)"|'([^']*)'|[^\s]+/g) ?? [];
  return matches.map((part) =>
    part.replace(/^"(.+)"$/, "$1").replace(/^'(.+)'$/, "$1"),
  );
};

const resolveExecutable = (
  command: string | undefined,
  args: string[],
): { cmd: string | undefined; args: string[] } => {
  if (!command || process.platform !== "win32") {
    return { cmd: command, args };
  }
  if (["npm", "npx", "pnpm", "yarn"].includes(command)) {
    return { cmd: "cmd.exe", args: ["/d", "/s", "/c", `${command}.cmd`, ...args] };
  }
  return { cmd: command, args };
};
