const messages: Record<string, string> = {
  blog_publish_target:
    "Choose a local destination outside the blog folder with room for a new site folder.",
  blog_publish_changed:
    "The publication review expired or the output changed. Review the files again.",
  blog_publish_output_missing: "Build the site to its default output directory first.",
  blog_publish_output_invalid: "The build output could not be read or contains unsupported files.",
  blog_publish_output_limit: "The build output exceeds the local publication limit.",
  blog_publish_write_failed: "Local publication failed. Check the destination and try again.",
  blog_asset_not_image:
    "An attachment does not match its image format. Check the file before syncing.",
  blog_article_retirement_required:
    "Remove published articles through the site's retirement workflow.",
  blog_asset_missing:
    "A referenced local image is missing from Git. Restore it or update the article.",
  blog_asset_referenced: "A deleted image is still referenced by this article.",
  blog_asset_too_large: "An image exceeds the 100 MiB GitHub file limit.",
  blog_file_changed: "The article changed on disk. Reopen it before saving.",
  blog_file_too_large: "This file exceeds the editor size limit.",
  blog_git_dirty: "Save or commit local changes before pulling.",
  blog_git_index_busy: "Finish the staged changes in Git first.",
  blog_git_diverged: "The branches diverged. Resolve the conflict in Git.",
  blog_git_push_pending: "Committed locally. Retry the push when GitHub is available.",
  blog_git_retry_pending: "Push the pending blog commit first.",
  blog_git_unpublished: "There are other unpublished commits. Review them in Git.",
  blog_git_remote: "Choose a repository with a GitHub origin.",
  blog_git_branch: "Check out a local branch before syncing.",
  blog_git_refresh: "Refresh the blog directory and select changes again.",
  blog_git_no_selection: "Select at least one changed article.",
  blog_git_failed: "Git sync failed. Check the repository and GitHub credentials.",
  blog_git_commit_failed: "Git could not create the commit. Check the author settings.",
  blog_git_timeout: "The Git operation timed out.",
  blog_git_unavailable: "Git is unavailable for this site.",
  blog_invalid_site: "Choose a supported Astro or Hugo blog folder.",
  blog_hugo_yaml_required: "This Hugo article requires YAML front matter to edit it in Studio.",
  blog_site_changed: "The selected site changed. Open the folder again.",
  blog_invalid_path: "Choose a Markdown file in the blog collection.",
  blog_read_failed: "The article could not be read.",
  blog_write_failed: "The file could not be saved. Check its permissions.",
  blog_busy: "Another blog operation is running.",
  blog_select_site: "Choose a blog folder first.",
  blog_selection_unavailable: "The blog folder setting is unavailable.",
};
export function messageForError(error: unknown) {
  const code = error instanceof Error ? error.message : String(error);
  return messages[code] ?? code;
}
