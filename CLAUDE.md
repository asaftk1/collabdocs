# CLAUDE.md

Rules for any AI agent working in this repository.

## Editing existing files
- Do not modify, delete, rename or move an existing file unless the task requires it.
- Before editing, list the files you plan to change and why, then wait for approval.
- Make the smallest change that solves the task.
- Do not refactor, reformat or rename unrelated code.
- Do not rewrite a whole file when a targeted edit is enough.
- Preserve the existing code style, naming and folder structure.

## Creating files
- Create only files the task needs.
- Check that a similar file or utility does not already exist.

## Ask before you
- Add, remove or upgrade a dependency.
- Change configuration, environment, build or CI files.
- Change the database schema or write a migration.
- Change a public API (routes, request or response shapes).
- Delete anything.

## Never
- Read, print or commit secrets (.env files, keys, tokens).
- Commit, push, merge or rewrite git history unless explicitly asked.
- Run destructive commands (rm -rf, git reset --hard, dropping a database).
- Delete, skip or weaken a test to make it pass.
- Edit generated files or third-party code (for example node_modules, build output).

## Working method
- Read the relevant code before changing it.
- If a requirement is unclear, ask instead of guessing.
- If you find an unrelated bug, report it and do not fix it.
- Write code comments in English only.

## Before reporting a task as done
- Run the existing tests and linter, if there are any.
- Report what changed, which files were touched, and what was verified.
- State clearly anything that failed or was not checked.