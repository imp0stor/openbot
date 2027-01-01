### Fixed

- After context compaction completes without a smaller usage report, the live context meter now clears the stale
  pre-compaction size instead of continuing to show the old number until the next turn reports fresh usage.
