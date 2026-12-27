# <img src="assets/icon.png" width="40" alt=""> Branchlight

**Code reviews made easy.** Review diffs in context, track your progress, and resolve GitHub comments right in Cursor or VS Code.

Switch between changed files and the full project tree without leaving your review. If you or your coding agent edit a file, only that file loses its review checkmark.

[![Reviewing formatReceipt.ts in a sample pull request](docs/branchlight.jpg)](docs/branchlight.mp4)

[Watch the 18-second demo](docs/branchlight.mp4) · [Square version](docs/branchlight-x.mp4)

In this animated sample PR, **All Files** reveals an unchanged currency formatter beside the new receipt code. Back in the diff, drag over lines 1–4 to draft a GitHub comment explaining where to move the file and which helper to reuse.

## Install in Cursor or VS Code

[Get Branchlight on Open VSX](https://open-vsx.org/extension/ka1ku/branchlight) or search for `ka1ku.branchlight` in Cursor’s Extensions view.

To install manually, [download the Branchlight VSIX](https://github.com/ka1ku/branchlight/releases/latest/download/branchlight.vsix). In Cursor or VS Code, open the Command Palette and run **Extensions: Install from VSIX…**. Select the downloaded file and reload if prompted.

Open a Git repository and click the **open book** in the Activity Bar.

Git is required. For automatic PR detection and GitHub comments, install the [GitHub CLI](https://cli.github.com/) and run `gh auth login`. Local review works without it.

## Review a branch

Use the checkmark in the diff toolbar or Changes header to mark the current file reviewed and advance. You can also run **Branchlight: Open Branchlight** or click **Review** in the status bar. The extension only adds its own file and folder decorations during a review.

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

If available, the GitHub CLI looks up the current branch's PR number and target. Disable this with `branchlight.autoDetectPullRequest`. Without a PR the default is origin's default branch, main or master. Fetch the latest remote refs yourself if needed. Review progress stays local. Posting comments and resolving threads update GitHub. Binary files and submodules are listed without text diffs.

## PR comments

The Changes tree shows open and resolved GitHub thread counts per file. Toggle the speech bubbles in the PR toolbar to show only files with comments. Files with all threads resolved stay visible with their names crossed out. Resolving a thread jumps to the next open thread in the file, wrapping around to earlier threads. In Comments Only, resolving the last one advances to the next file with unresolved threads. An open draft pauses automatic navigation. Toggle again to restore your previous view. Resolve or reopen a thread from its header. Counts update when GitHub confirms the action. The review toolbar opens general PR comments and reviews. Claude and Linear posts on GitHub appear alongside other authors. No separate connection is needed.

Line threads appear below the corresponding diff line. Resolved threads start collapsed. Other file threads includes outdated comments and threads without a reliable line match. Use the right-hand overview to jump to additions, deletions, and threads. Refresh the comparison to fetch new comments.

Hover over a line in the GitHub patch and click **+** to start a thread. Drag down or up the line numbers, or Shift-click another **+** to extend a draft. Select consecutive eligible lines on one side of the patch. Edit or delete your own comments and replies when GitHub permits it. Deleting requires confirmation. Use **New PR comment** for a general note. Drafts stay in the current view until you select **Post on GitHub** or leave the file. Push local-only edits before commenting on those lines.

**Reply** opens a draft. **Reply & Resolve** posts your reply and then resolves the thread before advancing. **Reply**, **Resolve on GitHub** and **Reopen on GitHub** update the shared PR using the current GitHub CLI account. Availability depends on GitHub permissions. Resolving a thread keeps the history. Marking a file reviewed stays local.

## Build

Use Node 22+, run `npm ci`, then `npm test` and `npm run package`. Install the resulting VSIX through Extensions → Install from VSIX. No runtime npm dependencies.
