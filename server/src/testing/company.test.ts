import { sep } from "node:path";
import { expect, it } from "vitest";
import { folder, neededFolders, paths, secretsFolder } from "@avs/core";
import { companyProjects } from "@avs/hosting";
import { setUpCompany } from "./company.js";

it("keeps its folders, projects and vault in its own temporary folder, never in the example company", () => {
  const before = secretsFolder();
  const t = setUpCompany();
  try {
    const places = [...neededFolders().map(folder), companyProjects.root(), secretsFolder(), paths.state, paths.logs];
    expect(places.filter((p) => p !== t.tmp && !p.startsWith(t.tmp + sep))).toEqual([]);
  } finally {
    t.restore();
  }
  expect(secretsFolder(), "and leaves no setting behind").toBe(before);
});
