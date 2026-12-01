# Plan: Trim the CI checks that repeat each other

Status: shipped. Released in 0.8.4. The work is ESM-198 and ESM-199 in the **0.8.1: Dependency planning and graph** release of the map. Their estimates, 1 point for ESM-198 and 2 for ESM-199, were agreed by Duncan Malcolm, the repository owner, in chat on 1 December 2026.

Two parts of CI do work another part already does. The React 18 and React 19 cells of `ci.yml` run the same test suite, and OSV-Scanner and Trivy both check the lockfile for vulnerable dependencies. The repeated tests only cost runner minutes, since every PR job finishes in about two minutes in parallel. The repeated scan costs more: Trivy fails every PR when a new advisory names any fixable dependency, including PRs that didn't touch it, which is the case ESM-194's docs had to explain. A Claude Code session reviewed the workflows on 30 November 2026, and the owner asked for this plan from its findings.

Items are numbered in the order they should be built. They touch different workflows, so either can go first.

1. [Run the tests once per Node version](#1-run-the-tests-once-per-node-version) (ESM-198)
2. [Gate on the vulnerabilities a pull request adds](#2-gate-on-the-vulnerabilities-a-pull-request-adds) (ESM-199)

## What it builds on

Merged or shipped:

- **ESM-177**, [Measure test coverage with a floor](code-review.md#2-measure-test-coverage-with-a-floor): already runs coverage in place of the tests in one cell, Node 26 / React 19. ESM-198 uses the same step conditions.
- **ESM-193**, [Close the zizmor findings in the GitHub workflows](../ENGINEERING-OVERVIEW.md#tests-and-ci): the concurrency groups, permission comments and job names that `test/workflows.test.mjs` checks. Both stories keep them.
- **ESM-194**, [Run zizmor and Trivy on every pull request](../ENGINEERING-OVERVIEW.md#tests-and-ci): added Trivy and made it a required check. ESM-199 narrows what it scans and keeps the job and its name.

Planned, and overlapping: none. No planned story changes the CI workflows.

## 1. Run the tests once per Node version

ESM-198. Each `ci.yml` cell runs `npm ci`, which installs the React version in `package-lock.json`, whatever the cell's name says. So the React 18 and React 19 cells for one Node version run the same `npm test`. Only `scripts/smoke-package.sh` installs the cell's React, into an empty project, and renders the board with it.

Change the `Run the tests` step's condition so it doesn't run in Node 20 / React 18, the one cell whose tests repeat another cell exactly. Node 26 needs both of its runs: Node 26 / React 19 runs coverage, and `assertFasterThan` skips its time limits under coverage, so Node 26 / React 18's plain `npm test` is the only place those limits are enforced on Node 26. Node 20 / React 18 keeps the build, validate, the schema check and the smoke test, which is the only check that exercises React 18 on Node 20.

Keep the matrix and the four cell names. They are required checks in the "Protect main" ruleset, so splitting the work into separate jobs would mean changing the ruleset in the same PR, for no gain in what is checked.

Done when:

- Node 20 / React 18 finishes without running `npm test`, and its smoke test still passes with React 18.
- Node 20 / React 19 and Node 26 / React 18 run `npm test`, and Node 26 / React 19 runs `npm run coverage`, as now.
- The required checks in the ruleset are unchanged, and the numbered list under `ci.yml` in the engineering overview says which cells run the tests.

Add a check to `test/workflows.test.mjs` that each Node version still runs `npm test` without coverage in one cell, so a later edit can't silently drop the tests or the time limits on one Node version.

This saves one test run of four, not two. Skipping the tests in both React 18 cells would save another, but would leave the time limits unchecked on Node 26.

## 2. Gate on the vulnerabilities a pull request adds

ESM-199. Four things check dependencies for known vulnerabilities today:

| Check | When | Fails on |
| --- | --- | --- |
| OSV-Scanner PR scan (`osv-scanner-pr.yml`), required | PRs and the merge queue | Vulnerabilities the PR adds, compared with the base branch |
| OSV-Scanner scheduled scan (`dependency-scan.yml`) | Pushes to `main` and weekly | Not required. It uploads every finding to the Security tab. Google's reusable workflow also fails the run by default. ESM-199 sets `fail-on-vuln: true` explicitly here and in the PR scan |
| Trivy `vuln` scanner (`security-scans.yml`), required | PRs, pushes to `main` and weekly | Any fixable vulnerability in the repository |
| Dependabot alerts | When an advisory is published | Nothing: it raises an alert |

Proposal: make the OSV-Scanner PR scan the one gate for dependency vulnerabilities, and change Trivy's scanners from `vuln,secret,misconfig` to `secret`. A PR then fails for a vulnerable dependency it adds, but not for an advisory published against one already on `main`. That one shows in the Security tab from the scheduled scan and as a Dependabot alert, and gets fixed in its own PR.

Drop `misconfig` too. Trivy's misconfiguration scanner reads Dockerfiles, Terraform, Kubernetes and similar files, and the repository has none. zizmor already audits the workflows.

Keep Trivy's `secret` scanner, although GitHub secret scanning and push protection are on. Trivy's rules cover more than the provider patterns push protection blocks, and it fails the PR rather than raising an alert.

Keep the job's name, `Trivy scans the repository`, so the ruleset doesn't change. Drop `--include-dev-deps` and `--ignore-unfixed`, which only apply to the `vuln` scanner, and update the `trivy fs` command quoted in the engineering overview.

Done when:

- A PR that adds a dependency with a known, fixable vulnerability fails `scan-pr / osv-scan`. Check this once on a throwaway branch before merging.
  Checked on 1 December 2026: a throwaway PR adding lodash 4.17.20 failed [`scan-pr / osv-scan`](https://github.com/duncan-m/auto-story-map/actions/runs/46596035957/job/142465276302) on its four advisories, while `Trivy scans the repository` passed.
- A PR that touches no dependency passes, even while `main` has an open advisory.
- Trivy still fails on a committed secret, and `test/workflows.test.mjs` checks for `--scanners secret`.
- The engineering overview's "Tests and CI" section says which check gates what, and the paragraph on a scan blocking an unrelated PR covers only zizmor and a failed Trivy download.

## UI mockup

No mockup: neither story changes the board or any other UI. Both change CI workflows and their docs.

## Architecture decisions

- **Where it runs:** in the existing GitHub Actions workflows, `ci.yml` and `security-scans.yml`. No new workflow, job or service.
- **Data and contracts:** the consumers are the "Protect main" ruleset, which names the required checks, and `test/workflows.test.mjs`, which reads the workflows. Neither story renames a job, so the ruleset is unchanged. The package, its exports, the map format and the host CI template, `templates/story-map-ci.yml`, are untouched, so hosts see no change.
- **Boundaries:** ESM-198 touches none: each Node version still runs the tests, with their time limits, against the lockfile's React 19, and each React version is still smoke-tested on both Node versions. ESM-199 changes the supply-chain gate, a security boundary. Today no PR merges while any fixable vulnerability is in the lockfile. After it, a PR is blocked only for vulnerabilities it adds, and existing ones are tracked as alerts. It reverses part of ESM-194, which made both scans "fail on any finding" when #215 merged. That behaviour isn't one of the decisions the engineering overview records as agreed. The alternative considered was keeping Trivy's `vuln` scanner and removing OSV-Scanner instead, which keeps the strict gate but keeps blocking unrelated PRs and loses the Security tab view. Agreed by the repository owner on 30 November 2026, in #233. Revisit if a known vulnerability stays on `main` for more than a week because nothing blocked it.
- **Reversibility:** each story is a revert of one workflow change. Restoring `vuln,misconfig` in Trivy's scanners brings back the strict gate at once.

## Decisions to make

| Question | Proposal |
| --- | --- |
| A. Which check gates dependency vulnerabilities on PRs? | Agreed by the owner on 30 November 2026: OSV-Scanner's PR scan, which fails only on what the PR adds. Trivy keeps only the `secret` scanner. |
| B. Should an existing vulnerability on `main` still block every PR? | Agreed by the owner on 30 November 2026: no. It is tracked in the Security tab and Dependabot alerts and fixed in its own PR. |
| C. Turn on Dependabot security updates? | Yes, separately. They are off, so today an alert raises no fix PR. It is a repository setting, not part of either story, and the owner changes it. |
| D. Keep testing Node 20, which reached end of life in April 2026? | Yes, while `engines` says `>=20`. Raising the minimum is a product decision with its own story and changelog entry, not part of this cleanup. |

## Not now

- **Dropping Node 20 from the matrix.** It is the oldest version `engines` promises, so testing it is still right. See decision D.
- **Running validate and the schema check in one cell only.** They are the same in every cell, but they take seconds, and moving them would change what each required check covers.
- **Trimming `release.yml`'s matrix.** It repeats CI at tag time on purpose: a tag can point at any commit, and its checks guard publishing.
- **Removing OpenSSF Scorecard.** It runs only on `main` and weekly, never on PRs, and publishes the repository's score.

## Effort and release fit

| Story | Points |
| --- | --- |
| ESM-198: Run the test suite once per Node version in CI | 1 |
| ESM-199: Fail a pull request only for the vulnerable dependencies it adds | 2 |
| **Total** | **3** |

Both are small CI changes placed beside ESM-193 and ESM-194 in 0.8.1. Neither ships in the package, so either can move to any release without affecting hosts.
