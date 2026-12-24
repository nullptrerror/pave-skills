# Contributing

Thank you for your help. Problems with a scan belong to [pave-core](https://github.com/nullptrerror/pave-core/issues/new/choose), and problems with the website to [pave-lens](https://github.com/nullptrerror/pave-lens/issues/new/choose).

You need Node.js 22 or newer. The scripts have no dependencies.

```sh
node scripts/test/run-tests.mjs
node scripts/pave-ws.mjs skills-index --check --repo .
node scripts/pave-ws.mjs neutral-check --repo .
```

[AGENTS.md](AGENTS.md) says where things are and how to add a skill, and [docs/writing.md](docs/writing.md) how to write one.

Give a pull request a title of the form `fix(scripts): ...` ([Conventional Commits](https://www.conventionalcommits.org)), because it becomes the commit message. Add a line to `CHANGELOG.md`, below a heading `## Unreleased`, if others will notice the change.

Your contribution gets the [MIT License](LICENSE) of the project.
