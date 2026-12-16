#!/usr/bin/env bun
/**
 * Asserts the registry serves <package>@<version> with a sha512 integrity and SLSA v1 provenance, and its tarball.
 *
 * Usage: bun .github/scripts/npm-release-metadata.ts <package> <version>
 */
const SLSA_V1 = "https://slsa.dev/provenance/v1";

interface NpmView {
  version?: unknown;
  dist?: { integrity?: unknown; attestations?: { provenance?: { predicateType?: unknown } } };
}

export function assertNpmReleaseMetadata(raw: string, pkg: string, version: string, exitCode: number): { version: string; provenance: string } {
  const spec = `${pkg}@${version}`;
  if (exitCode !== 0) throw new Error(`${spec}: npm view exited ${exitCode}; the registry answer above is not trusted`);
  let doc: NpmView;
  try {
    doc = JSON.parse(raw);
  } catch {
    throw new Error(`${spec}: npm view printed no JSON (got ${JSON.stringify(raw.slice(0, 120))})`);
  }
  if (doc.version !== version) {
    throw new Error(`${spec}: registry serves version ${String(doc.version)}, expected ${version}`);
  }
  const integrity = doc.dist?.integrity;
  if (typeof integrity !== "string" || !integrity.startsWith("sha512-")) {
    throw new Error(`${spec}: dist.integrity is not a sha512 digest (got ${JSON.stringify(integrity)})`);
  }
  const provenance = doc.dist?.attestations?.provenance?.predicateType;
  if (provenance !== SLSA_V1) {
    throw new Error(`${spec}: no ${SLSA_V1} provenance attestation (got ${JSON.stringify(provenance)})`);
  }
  return { version, provenance };
}

export type ViewResult = { stdout: string; exitCode: number };

export async function viewWhenPublished(view: () => ViewResult, pkg: string, version: string, attempts: number, waitMs: number): Promise<ViewResult> {
  const passes = (r: ViewResult) => {
    try {
      assertNpmReleaseMetadata(r.stdout, pkg, version, r.exitCode);
      return true;
    } catch {
      return false;
    }
  };
  let result = view();
  for (let i = 1; i < attempts && !passes(result); i++) {
    await Bun.sleep(waitMs);
    result = view();
  }
  return result;
}

export async function tarballWhenServed(url: string, attempts: number, waitMs: number): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    const status = await fetch(url).then(
      (r) => r.status,
      (e) => {
        console.error(`${url}: ${e}`);
        return 0;
      },
    );
    if (status === 200 || attempt >= attempts) return status;
    await Bun.sleep(waitMs);
  }
}

// The registry caches a tarball's 404 for 300 s (#1731), so the whole wait has to be longer than that.
const ATTEMPTS = 20;
const WAIT_MS = 30_000;

if (import.meta.main) {
  const [pkg, version] = process.argv.slice(2);
  if (!pkg || !version) {
    console.error("usage: npm-release-metadata.ts <package> <version>");
    process.exit(2);
  }
  // The whole document: a comma-joined field list makes npm print nothing at all (v1.29.1-cli, v1.30.0-cli lanes).
  const view = await viewWhenPublished(
    () => {
      const run = Bun.spawnSync(["npm", "view", `${pkg}@${version}`, "--json", "--prefer-online"], {
        stdout: "pipe",
        stderr: "inherit",
      });
      return { stdout: run.stdout.toString(), exitCode: run.exitCode ?? 1 };
    },
    pkg,
    version,
    ATTEMPTS,
    WAIT_MS,
  );
  try {
    const { provenance } = assertNpmReleaseMetadata(view.stdout, pkg, version, view.exitCode);
    const { tarball } = JSON.parse(view.stdout).dist;
    const status = await tarballWhenServed(tarball, ATTEMPTS, WAIT_MS);
    if (status !== 200) throw new Error(`${pkg}@${version}: ${tarball} answered ${status}, expected 200`);
    console.log(`ok: ${pkg}@${version} on the registry with ${provenance}`);
  } catch (e) {
    console.error(`::error::FAIL: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
