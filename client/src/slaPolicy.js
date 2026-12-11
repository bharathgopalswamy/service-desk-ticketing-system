import { createContext, useContext } from "react";
import { calendarById, ROUND_THE_CLOCK } from "../../shared/slaCalendar.js";

/**
 * The SLA calendars published by the API (GET /api/meta → sla). App loads
 * them together with the session, before any ticket is shown. If that
 * request fails, tickets fall back to the 24×7 clock. Deadlines are still
 * right (the server sets them); only "time left" is then wall-clock time.
 */
export const SlaPolicyContext = createContext({ calendars: {} });

/** The calendar a ticket's SLA is measured on. */
export function useTicketCalendar(ticket) {
  const policy = useContext(SlaPolicyContext);
  try {
    return calendarById(policy.calendars, ticket?.slaCalendar);
  } catch {
    return ROUND_THE_CLOCK;
  }
}
