# Branchlight

Review a branch in Cursor or VS Code. Click the branch and checkmark icon in the Activity Bar to start reviewing automatically. Use the checkmark in the diff toolbar or Changes header to mark the current file reviewed and advance. You can also run **Branchlight: Open Branchlight** or click **Review** in the status bar. The extension only adds its own file and folder decorations during a review.

Use the files icon at the top of Branchlight to show all files committed at HEAD alongside deleted changes. The filter icon returns to changed files only. Unchanged folders start collapsed. Left-click a changed file for its diff or an unchanged file for its working copy. Right-click and choose **Open Working File**, or use the file shortcut on hover. Deleted files only have a diff. Use the checkmark to advance and the undo arrow to clear a review. The regular Explorer retains its normal click behavior. End review from the status bar or the sidebar menu.

| Shortcut | Action |
| --- | --- |
| Ctrl+Alt+R | Start or stop |
| Ctrl+Alt+F | Switch between all files and changed files |
| Ctrl+Alt+D | Open diff for selected file |
| Ctrl+Alt+↓ / ↑ | Next / previous file |
| Ctrl+Alt+Enter | Mark reviewed and advance, or unmark |
| Ctrl+Alt+P | Find a changed file |
| Ctrl+Alt+O | Open the working file |

Use Control and Option on macOS. Search the command palette for **Branchlight** to choose a different base or refresh. The progress count is local to this workspace, branch and base. A new diff invalidates the corresponding checkmark.

## Comparison

In a trusted local worktree, Branchlight runs Git against the merge base and HEAD. Staged, unstaged, and untracked edits are excluded. Both diff panes show read-only Git snapshots. If available, the GitHub CLI looks up the current branch's PR number and target. Disable this with `branchlight.autoDetectPullRequest`. Without a PR the default is origin's default branch, main or master. Fetch the latest remote refs yourself if needed. No checkout, writes to the repository, tracking service or GitHub review submission. Binary files and submodules are listed without text diffs.

## Build

Use Node 22+, run `npm ci`, then `npm test` and `npm run package`. Install the resulting VSIX through Extensions → Install from VSIX. No runtime npm dependencies.
