# Contributing to Auto Story Map

For a small first contribution, look for [good first issues](https://github.com/duncan-m/auto-story-map/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22). Docs corrections and small examples are welcome. Comment on the issue with what you plan to take on so others can see where help is needed.

[Open an issue](https://github.com/duncan-m/auto-story-map/issues/new) to report a bug or suggest a change. For bugs, include the Auto Story Map and Node.js versions, where you saw it, the steps to reproduce it, and what you expected. Use a small example map with any private details removed if the issue depends on map contents.

## Run the project locally

Use Node.js 20 or newer. Fork the repository if you need write access, clone your fork, and run these commands from the checkout.

```sh
npm ci
npm run build
npm run lint
npm run validate
npm test
```

Run `npm run demo` and open [the local story map](http://127.0.0.1:4173/story-map) to try the library's own map. Use a full clone so the demo can read its history.

The repository's `.gitattributes` merges `product/story-map.yaml` story by story. To turn that on in your clone, run this once after the build:

```sh
node dist/cli.js merge-driver --install --command "node dist/cli.js"
```

## Open a pull request

1. Make your change on a descriptive branch, such as `docs/clarify-preview-setup`.
2. Update [`product/story-map.yaml`](product/story-map.yaml) in the same PR if your change affects a user journey, story scope, release assignment or delivery status. Look for an existing story before adding one. Follow the [story map guide](docs/story-map.md) and the [repository instructions](AGENTS.md).
3. Run the checks above and review your diff. Run `npx story-map diff origin/main` for the PR's **Story map changes** section. If `origin` points to your fork, fetch the upstream default branch and use it as the comparison base.
4. Open a PR against `main`, fill in the [PR template](.github/pull_request_template.md), and link any issue it addresses. Include the checks you ran and screenshots for visual changes.

See the [engineering overview](docs/ENGINEERING-OVERVIEW.md) for the project layout and review process.
