export type ChangedFile = {
  /** Absolute path as Claude passed it to the tool. */
  path: string
  /** `new` when Write created it, `edited` otherwise. */
  kind: 'new' | 'edited'
  /** Lines added / removed in total this session (absent in older saved state). */
  added?: number
  removed?: number
  /** Time of the latest change, ms since epoch. */
  at?: number
}

export type AgentRun = {
  id: string
  /** The subagent's type (`Explore`, `general-purpose`, ...), or `agent` when none was named. */
  type: string
  /** The short description Claude gave the run. */
  description: string
  status: 'running' | 'done' | 'failed' | 'denied'
  /** The model it was asked to use (an alias such as `sonnet`), when the call named one. */
  model?: string
  /** The engine's id for the run, used to look up its live model and status. */
  agentId?: string
  startedAt: number
  /** When the run ended. Only trustworthy when `endKnown` is true. */
  endedAt?: number
  /**
   * True when `endedAt` is the real end: the Agent call itself ran to the end
   * (a foreground agent), or the timer saw a background agent stop. Otherwise
   * (a hand-off, or a run from before the plugin was reloaded) no duration is shown.
   */
  endKnown?: boolean
}

/** Where the repository stands, for the Git tab. Read again with the list; not saved. */
export type GitInfo = {
  /** Empty when no branch is checked out. */
  branch: string
  /** The remote branch it tracks, such as `origin/main`; empty when none. */
  upstream: string
  hasRemote: boolean
  /** Commits not pushed yet / on the remote but not here (as of the last fetch). */
  ahead: number
  behind: number
  /** The newest tag reachable from here, taken as the last release; empty when none. */
  tag: string
  sinceTag: number
  commits: { hash: string; when: string; subject: string; unpushed: boolean }[]
}

declare module 'claude-code' {
  interface PluginState {
    'side-pane': {
      files: Shaped<ChangedFile[]>
      agents: Shaped<AgentRun[]>
    }
  }
}
