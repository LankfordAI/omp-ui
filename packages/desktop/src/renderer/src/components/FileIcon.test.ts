import { describe, expect, it } from "vitest";
import bashLight from "../assets/file-icons/bash.svg";
import bashDark from "../assets/file-icons/bash_dark.svg";
import jsonIcon from "../assets/file-icons/json.svg";
import npmIcon from "../assets/file-icons/npm.svg";
import terraformIcon from "../assets/file-icons/terraform.svg";
import { resolveFileIconUrl } from "./FileIcon";

describe("resolveFileIconUrl — Terraform", () => {
  it.each([
    "projects/TechOPS/HOP-NonProd/NetBird/instance.tf",
    "terraform.tfvars",
    "prod.auto.tfvars",
    "netbird_userdata.sh.tftpl",
    "terraform.tfstate",
    "out.tfplan",
    "unit.tftest.hcl",
    "aws.tfmock.hcl",
    "providers.tfcomponent.hcl",
    "deployments.tfdeploy.hcl",
    "main.tfstack.hcl",
    "resources.tfquery.hcl",
    "backend.hcl",
    "terragrunt.hcl",
  ])("resolves single extension path %s to terraformIcon", (path) => {
    expect(resolveFileIconUrl(path, true)).toBe(terraformIcon);
    expect(resolveFileIconUrl(path, false)).toBe(terraformIcon);
  });

  it.each([
    "main.tf.json",
    "override.tf.json",
    "terraform.tfvars.json",
    "prod.auto.tfvars.json",
    "unit.tftest.json",
    "aws.tfmock.json",
    "terraform.tfstate.backup",
  ])("resolves compound suffix %s to terraformIcon instead of jsonIcon", (path) => {
    const resolved = resolveFileIconUrl(path, true);
    expect(resolved).toBe(terraformIcon);
    expect(resolved).not.toBe(jsonIcon);
    expect(resolveFileIconUrl(path, false)).toBe(terraformIcon);
  });

  it.each([
    ".terraformrc",
    "terraform.rc",
    ".terraformignore",
    ".terraform.lock.hcl",
    ".terraform-version",
  ])("resolves exact basename %s to terraformIcon", (path) => {
    expect(resolveFileIconUrl(path, true)).toBe(terraformIcon);
    expect(resolveFileIconUrl(path, false)).toBe(terraformIcon);
  });

  it("handles uppercase names, Windows paths, trailing slashes, and line fragments", () => {
    expect(resolveFileIconUrl("MAIN.TF", true)).toBe(terraformIcon);
    expect(resolveFileIconUrl("MAIN.TF.JSON", true)).toBe(terraformIcon);
    expect(resolveFileIconUrl("TERRAFORM.RC", true)).toBe(terraformIcon);
    expect(resolveFileIconUrl("C:\\infra\\terraform.tfvars", true)).toBe(terraformIcon);
    expect(resolveFileIconUrl("infra/main.tf/", true)).toBe(terraformIcon);
    expect(resolveFileIconUrl("C:\\infra\\main.tf.json\\", true)).toBe(terraformIcon);
    expect(resolveFileIconUrl("variables.tf#42", true)).toBe(terraformIcon);
    expect(resolveFileIconUrl("infra/prod.auto.tfvars.json#10", false)).toBe(terraformIcon);
  });

  it("preserves non-Terraform mappings and rejects stemless dotfiles and schemes", () => {
    expect(resolveFileIconUrl("tf.json", true)).toBe(jsonIcon);
    expect(resolveFileIconUrl("tsconfig.json", true)).toBe(jsonIcon);
    expect(resolveFileIconUrl("package.json", true)).toBe(npmIcon);
    expect(resolveFileIconUrl("script.sh", true)).toBe(bashDark);
    expect(resolveFileIconUrl("script.sh", false)).toBe(bashLight);

    for (const stemless of [".tf", ".tfvars", ".hcl", ".tfstate.backup"]) {
      expect(resolveFileIconUrl(stemless, true)).toBeNull();
      expect(resolveFileIconUrl(`dir/${stemless}`, false)).toBeNull();
    }

    // Stemless compound .json dotfiles do not match BY_COMPOUND_SUFFIX;
    // they fall through to BY_EXTENSION["json"] like any other *.json dotfile.
    for (const dotJson of [".tf.json", ".tfvars.json", ".tftest.json", ".tfmock.json"]) {
      expect(resolveFileIconUrl(dotJson, true)).toBe(jsonIcon);
      expect(resolveFileIconUrl(dotJson, true)).not.toBe(terraformIcon);
      expect(resolveFileIconUrl(`dir/${dotJson}`, false)).toBe(jsonIcon);
    }

    expect(resolveFileIconUrl("git://diff", true)).toBeNull();
    expect(resolveFileIconUrl(undefined, true)).toBeNull();
    expect(resolveFileIconUrl("", true)).toBeNull();
  });
});
