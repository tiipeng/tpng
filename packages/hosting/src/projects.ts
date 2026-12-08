import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { folder, instance, paths, readJson } from "@avs/core";

/** The company's own projects: one git folder per product under the company projects folder. Tests replace these. */
export const companyProjects = {
  root(): string {
    return folder("company_projects");
  },
  /** state/projects.json: product name → project folder. */
  registry(): string {
    return join(paths.state, "projects.json");
  },
  /**
   * Folders of the projects the company created itself, with their git folders: product development may write there
   * (otherwise Codex protects .git even in writable folders).
   */
  projectFolders(): string[] {
    const folders = Object.values(readJson<Record<string, string>>(companyProjects.registry(), {}));
    const git = folders.map((o) => join(o, ".git")).filter((g) => existsSync(g) && statSync(g).isDirectory());
    return [companyProjects.root(), ...folders, ...git];
  },
};

/** Whether company projects get addresses of their own: only when the company has a domain. */
export const hasOwnAddresses = (): boolean => Boolean(instance.domain?.trim());

/** The own address of a company project: https://<folder name>.<domain>. */
export const projectAddress = (projectFolder: string): string => `https://${basename(projectFolder)}.${instance.domain}`;

/** The contact address of a company project, forwarded to the company mailbox. */
export const projectContact = (projectFolder: string): string => `${basename(projectFolder)}@${instance.domain}`;

export const isCompanyProject = (projectFolder: string | null | undefined): boolean =>
  Boolean(projectFolder) && dirname(projectFolder as string) === companyProjects.root();

/** {name: folder} of all projects the shell created for the company. */
export function projects(): Record<string, string> {
  return Object.fromEntries(companyProjects.projectFolders().filter((o) => dirname(o) === companyProjects.root())
    .map((o) => [basename(o), o]));
}
