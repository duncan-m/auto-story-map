# Releasing

Releases are published to npm by [the release workflow](../.github/workflows/release.yml) when a version tag is pushed. The workflow runs the full test matrix, publishes with provenance, and creates a GitHub release from the matching [changelog](../CHANGELOG.md) section.

## How the workflow publishes

The workflow has three jobs:

1. **check** runs the full test matrix. It installs with `npm ci --ignore-scripts` and then runs `npm run build` itself.
2. **pack** builds the package once and packs it with `npm pack`. It has only read access to the repository and cannot publish. It uploads the `.tgz` as a workflow artifact.
3. **publish** downloads that tarball, checks that the tag matches the version in `package.json` and in the changelog, checks that the tarball’s `package.json` is identical to the committed one, and publishes it with `npm publish <tarball> --provenance`. Then it creates the GitHub release.

The publish job must never install dependencies or run `npm ci`. It has `id-token: write`, so any step in it can ask GitHub for the OpenID Connect token that npm trusted publishing accepts. A compromised dependency's install script could use that token to publish a malicious version, and npm would give it a valid provenance statement. Publishing a tarball runs no lifecycle scripts, so nothing but the workflow's own steps runs there. Keep any new build or test step in **check** or **pack**.

No job restores a dependency cache, so `setup-node` runs with `package-manager-cache: false` in all three. A run for a tag can restore caches that runs on `main` saved. If one of those runs were compromised, a poisoned cache could change what **pack** builds and **publish** ships. Releases are rare, so a fresh install costs little.

The tarball itself is untrusted for the same reason: **pack** runs dependency code during the build, which could rewrite `package.json` before it is packed. `npm publish` reads `publishConfig` from the tarball, so a changed `publishConfig` could send the publish, and its OpenID Connect token, to another registry or through a proxy. The publish job therefore fails unless the packed `package.json` equals the one committed at the tag, and `publishConfig` may only set `access`. It also passes the registry, proxy and TLS settings on the command line, which take precedence over `publishConfig`. If you need another `publishConfig` key, add it to the allowed list in the workflow in the same PR.

## Set up publishing once

npm can only trust a workflow for a package that already exists, so publish the first version from a maintainer’s machine.

1. Check out the release commit on `main` in a clean clone, then run `npm ci --ignore-scripts`, `npm run build`, `npm test` and `npm publish --access public --ignore-scripts`. Skipping install scripts keeps dependencies from running code on your machine while you are signed in to npm. npm asks you to sign in and confirm with two-factor authentication.
2. In the package’s settings on npmjs.com, add a trusted publisher for GitHub Actions with these values:
   - Organization or user: `duncan-m`
   - Repository: `auto-story-map`
   - Workflow filename: `release.yml`
   - Environment: `npm`
3. Push the version tag as described in step 5 below. The workflow sees that the version is already on npm, skips publishing and creates the GitHub release.

Later releases authenticate through the workflow’s OpenID Connect token, so the repository holds no npm token. The publish job runs in a GitHub environment called `npm`. To require approval before each publish, add required reviewers to that environment in the repository settings.

## Release a version

1. On a branch, set the new version with `npm version <version> --no-git-tag-version`. Before 1.0.0, use a minor version for breaking changes and a patch version for fixes.
2. Add a `## <version>` section to `CHANGELOG.md`, or rename the `## Unreleased` section. The board's version footer links to this heading, and a test checks that it exists. Mark breaking changes and link to the upgrade steps.
3. For breaking changes, add an upgrade section to `docs/story-map.md` and update the upgrade links in `README.md` and `AGENTS.md`.
4. Run `npm run known-versions` and commit `templates/known-versions.json` if it changed. It records the hash of each set-up template from every earlier release tag, so the upgrade review recognises hosts set up before versions were recorded. The release workflow regenerates it from the tags and stops if the committed file differs. See [What the set-up markers mean](story-map.md#what-the-set-up-markers-mean).
   In `templates/changes.yaml`, put the lines for every unreleased version under the version being released, since a test checks that each released version in it is a tag whose templates changed.
5. Merge the PR into `main`.
6. Tag the merge commit and push the tag:

   ```sh
   git tag v<version>
   git push origin v<version>
   ```

The workflow stops before publishing if the tag does not match `package.json`, the changelog has no section for the version, or `templates/known-versions.json` is out of date.

## If the repository is renamed

GitHub redirects the old URLs, but update these to match the new name: `repository`, `homepage` and `bugs` in `package.json`, the `$id` in `scripts/build-schema.mjs` (then rebuild and commit `story-map.schema.json`), the links in `README.md` and `CHANGELOG.md`, `sourceBaseUrl` in `example/demo.mjs`, and the repository in the npm trusted publisher settings.
