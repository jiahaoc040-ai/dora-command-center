/** Forge variables read by the backend (resolvers, Rovo actions, MCP tools). */
import { resolveReportingCalendarConfig, type ReportingCalendarConfig } from './domain/deadlines';

/** Calendar for the Art. 5(4) weekend / bank holiday rule. */
export const reportingCalendarConfig = (): ReportingCalendarConfig => resolveReportingCalendarConfig(process.env);
