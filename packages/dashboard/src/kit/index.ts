// Layout
export { Grid, Metric, Metrics, Page, Section, Stack } from './layout';
export { Table, type Column } from './table';
export { Markdown } from './markdown';
export { Pages, usePages, type PageEntry } from './pages';
export { Segmented, Tabs } from './kept';
export { StatusMark } from './status-mark';
export { ErrorBoundary } from './boundary';
export { Sheet } from './sheet';
export { SearchInput, Toolbar } from './toolbar';
export { TextDiff } from './diff-view';
export { Suggested } from './suggested';

// Charts
export { LineChart, type ChartProps } from './charts/line-chart';
export { BarChart } from './charts/bar-chart';
export { Sparkline } from './charts/sparkline';
export type { Series, Tone } from './charts/parts';

// Blocks
export { Approvals, GateCard } from './blocks/approvals';
export { ChangeHistory, UndoChangeButton } from './blocks/changes';
export { Documents } from './blocks/documents';
export { Feedback } from './blocks/feedback';
export { Outcome } from './blocks/outcome';
export { History, UndoLastRun } from './blocks/history';
export { latestWithOutputs, Outputs } from './blocks/outputs';
export { Parameters } from './blocks/parameters';
export { MessageThread } from './blocks/message-thread';
export { NewTask } from './blocks/new-task';
export { formatValue, RecordHistory, RecordTable } from './blocks/records';
export { RunButton } from './blocks/run-button';
export { RunFacts } from './blocks/run-facts';
export { ProposeScheduleButton, Schedules } from './blocks/schedules';
export { currentRun, DecidedGate, Stages } from './blocks/stages';
export { needsSetup, RunProblem } from './blocks/run-problem';
export { Started, TaskButton } from './blocks/task-button';
export { WorkflowButton } from './blocks/workflow-button';
export { ExportButton, ImportButton } from './blocks/transfer';
// M6d: filled by tasks 1 (bundles and documents), 2 (actions) and 5 (the run panel).
export { BundleView } from './blocks/bundle-view';
export { DocumentView } from './blocks/document-view';
export { ActionButton } from './blocks/action-button';
export { ActionForm } from './blocks/action-form';
export { RunPanel } from './blocks/run-panel';
// M11: what's left of the suite's setup.
export { SetupChecklist } from './blocks/setup-checklist';

// Records
export { ALWAYS_ASK_KINDS, inputsFromRecord, isAlwaysAskKind, seriesFromHistory, type HistoryPoint } from './records';

// Schedules' wording
export { cronOf, describeCron, scheduleState, whenOf, whenText, type When } from './schedule';

// Wording and icons
export * from './format';
export * from './icons';
