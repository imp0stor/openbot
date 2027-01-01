### Fixed

- Editing non-breaking settings on a custom OpenAI-compatible provider (such as a model's Max output) while an
  OpenCode turn is active no longer marks the endpoint as removed until OpenCode reloads.
- OpenCode clients started with the current custom-provider configuration revision are no longer rejected as removed
  while older clients wait for a reload.
