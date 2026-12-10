export type MailDirectory = { current: string; collapsed: readonly string[]; generation: number };
export type MailDirectoryChange = Partial<Pick<MailDirectory, "current" | "collapsed">>;

export const defaultDirectory: MailDirectory = { current: "INBOX", collapsed: [], generation: 0 };
