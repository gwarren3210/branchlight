# Branchlight

Review a branch in Cursor or VS Code. Click the open book icon in the Activity Bar to start reviewing automatically. Use the checkmark in the diff toolbar or Changes header to mark the current file reviewed and advance. You can also run **Branchlight: Open Branchlight** or click **Review** in the status bar. The extension only adds its own file and folder decorations during a review.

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

Use the comparison icon at the top of the sidebar to choose a mode.

| Mode | Compared revisions |
| --- | --- |
| Working Tree (default) | Merge base to saved files, including staged, unstaged and non-ignored untracked files |
| Branch | Merge base to local HEAD, including unpushed commits |
| Local Changes | HEAD to saved files, including non-ignored untracked files |

In the native diff, Working Tree and Local Changes open the working file on the right. Editing clears that file’s checkmark immediately. Save to update the list and counts. External changes are checked every five seconds while focused. Branch uses read-only snapshots. Each mode keeps separate progress.

If available, the GitHub CLI looks up the current branch's PR number and target. Disable this with `branchlight.autoDetectPullRequest`. Without a PR the default is origin's default branch, main or master. Fetch the latest remote refs yourself if needed. No checkout, writes to the repository, tracking service or GitHub review submission. Binary files and submodules are listed without text diffs.

## Discussions

When GitHub CLI finds a PR, Discussions shows GitHub conversation comments, review summaries, decisions and inline threads. Claude and Linear integration posts on GitHub are labeled by author. Refresh from the discussion toolbar. Click a line discussion to jump to the diff. Use the comment icon to read the entire thread or follow the external link to reply at the source.

All text files open in the unified review diff with the same toolbar. Each conversation appears directly under its corresponding added, removed or unchanged line. Select **Cursor diff** for the editable native comparison. Next thread is disabled when there are no anchored discussions. Resolved threads start collapsed. When local edits shift lines, Branchlight verifies the location against the original text. Outdated, ambiguous and general comments stay in Discussions. Local Claude chats are private and are never scanned.

For issue-only comments, use **Branchlight: Connect or Disconnect Linear** to store a read-only personal Linear API key in Cursor secret storage. Submit a blank value to remove it. An inherited LINEAR_API_KEY is also supported. Branchlight looks up at most twelve issue identifiers in the PR title, description, branch and Linear integration comments through Linear’s GraphQL API. Discussion access is read-only.

## Build

Use Node 22+, run `npm ci`, then `npm test` and `npm run package`. Install the resulting VSIX through Extensions → Install from VSIX. No runtime npm dependencies.
