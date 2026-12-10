# atomic-chat-conf

## Planning and features

- Plans for this repository live in ../atomic-chat-spec (OpenSpec store
  `atomic-chat-spec`; `openspec doctor` shows it). Features are planned there
  with `/feature`; this repository's part is executed here with
  `/add-dir ../atomic-chat-spec`, then `/feature-exec <change-id>`.
- This repository's tasks.md prefix: `conf:`.
- Never plan with `superpowers:brainstorming` or `superpowers:writing-plans`,
  and never create `docs/superpowers/*`.
- Worktree preference: none. Work on branch `change/<change-id>` in place.
- Verify with: `make validate`.
- Bug fixes and small edits in this repository alone need no OpenSpec change.

## Atomic Engine releases

Follow the [Atomic Engine release procedure](README.md#releasing-an-atomic-engine-revision) when changing engine artifacts, GPU support, launch options or qualified weights. Publish each change under a fresh revision. The procedure covers per-target qualification and withdrawing a tag that clients have cached with conflicting metadata.
