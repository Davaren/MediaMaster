export interface DateRangeMs {
  dateFromMs?: number;
  dateToMs?: number;
}

export function parseIsoDateLocal(iso: string): { y: number; m: number; d: number } | null {
  const m = iso.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const test = new Date(y, mo - 1, d);
  if (test.getFullYear() !== y || test.getMonth() !== mo - 1 || test.getDate() !== d) return null;
  return { y, m: mo, d };
}

export function localDayStartMs(y: number, m: number, d: number): number {
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

export function localDayEndMs(y: number, m: number, d: number): number {
  return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
}

export function photoDateInRange(dateTakenMs: number, range: DateRangeMs): boolean {
  if (!Number.isFinite(dateTakenMs) || dateTakenMs <= 0) return false;
  if (range.dateFromMs !== undefined && dateTakenMs < range.dateFromMs) return false;
  if (range.dateToMs !== undefined && dateTakenMs > range.dateToMs) return false;
  return true;
}

export function parseRelativeDateRange(
  phrase: string,
  referenceDate: Date = new Date(),
): DateRangeMs | null {
  const text = phrase.trim().toLowerCase();
  if (!text) return null;

  const y = referenceDate.getFullYear();
  const m = referenceDate.getMonth() + 1;
  const d = referenceDate.getDate();

  const startOfWeek = (ref: Date): Date => {
    const copy = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
    const day = copy.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    copy.setDate(copy.getDate() + diff);
    return copy;
  };

  const endOfWeek = (ref: Date): Date => {
    const start = startOfWeek(ref);
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    return end;
  };

  if (text === 'today') {
    return { dateFromMs: localDayStartMs(y, m, d), dateToMs: localDayEndMs(y, m, d) };
  }
  if (text === 'yesterday') {
    const prev = new Date(y, m - 1, d);
    prev.setDate(prev.getDate() - 1);
    return {
      dateFromMs: localDayStartMs(prev.getFullYear(), prev.getMonth() + 1, prev.getDate()),
      dateToMs: localDayEndMs(prev.getFullYear(), prev.getMonth() + 1, prev.getDate()),
    };
  }

  if (text === 'this week') {
    const start = startOfWeek(referenceDate);
    const end = endOfWeek(referenceDate);
    return {
      dateFromMs: localDayStartMs(start.getFullYear(), start.getMonth() + 1, start.getDate()),
      dateToMs: localDayEndMs(end.getFullYear(), end.getMonth() + 1, end.getDate()),
    };
  }
  if (text === 'last week') {
    const prev = new Date(referenceDate);
    prev.setDate(prev.getDate() - 7);
    const start = startOfWeek(prev);
    const end = endOfWeek(prev);
    return {
      dateFromMs: localDayStartMs(start.getFullYear(), start.getMonth() + 1, start.getDate()),
      dateToMs: localDayEndMs(end.getFullYear(), end.getMonth() + 1, end.getDate()),
    };
  }

  if (text === 'this month') {
    const lastDay = new Date(y, m, 0).getDate();
    return { dateFromMs: localDayStartMs(y, m, 1), dateToMs: localDayEndMs(y, m, lastDay) };
  }
  if (text === 'past 30 days') {
    const from = new Date(y, m - 1, d);
    from.setDate(from.getDate() - 29);
    return {
      dateFromMs: localDayStartMs(from.getFullYear(), from.getMonth() + 1, from.getDate()),
      dateToMs: localDayEndMs(y, m, d),
    };
  }
  if (text === 'last month') {
    const prev = new Date(y, m - 2, 1);
    const lastDay = new Date(prev.getFullYear(), prev.getMonth() + 1, 0).getDate();
    return {
      dateFromMs: localDayStartMs(prev.getFullYear(), prev.getMonth() + 1, 1),
      dateToMs: localDayEndMs(prev.getFullYear(), prev.getMonth() + 1, lastDay),
    };
  }

  if (text === 'this year') {
    return { dateFromMs: localDayStartMs(y, 1, 1), dateToMs: localDayEndMs(y, 12, 31) };
  }
  if (text === 'last year') {
    return {
      dateFromMs: localDayStartMs(y - 1, 1, 1),
      dateToMs: localDayEndMs(y - 1, 12, 31),
    };
  }
  if (text === 'past 12 months') {
    const from = new Date(y, m - 1, d);
    from.setFullYear(from.getFullYear() - 1);
    from.setDate(from.getDate() + 1);
    return {
      dateFromMs: localDayStartMs(from.getFullYear(), from.getMonth() + 1, from.getDate()),
      dateToMs: localDayEndMs(y, m, d),
    };
  }

  const pastDays = text.match(/^past (\d+) days?$/);
  if (pastDays) {
    const n = Math.min(365, Math.max(1, Number(pastDays[1])));
    const from = new Date(y, m - 1, d);
    from.setDate(from.getDate() - (n - 1));
    return {
      dateFromMs: localDayStartMs(from.getFullYear(), from.getMonth() + 1, from.getDate()),
      dateToMs: localDayEndMs(y, m, d),
    };
  }

  const pastMonths = text.match(/^past (\d+) months?$/);
  if (pastMonths) {
    const n = Math.min(24, Math.max(1, Number(pastMonths[1])));
    const from = new Date(y, m - 1 - n, d);
    return {
      dateFromMs: localDayStartMs(from.getFullYear(), from.getMonth() + 1, from.getDate()),
      dateToMs: localDayEndMs(y, m, d),
    };
  }

  if (text === 'last summer') {
    const year = m <= 8 ? y - 1 : y;
    return { dateFromMs: localDayStartMs(year, 6, 1), dateToMs: localDayEndMs(year, 8, 31) };
  }

  if (text === 'springtime' || text === 'spring') {
    return { dateFromMs: localDayStartMs(y, 3, 1), dateToMs: localDayEndMs(y, 5, 31) };
  }
  if (text === 'summer') {
    return { dateFromMs: localDayStartMs(y, 6, 1), dateToMs: localDayEndMs(y, 8, 31) };
  }
  if (text === 'fall' || text === 'autumn') {
    return { dateFromMs: localDayStartMs(y, 9, 1), dateToMs: localDayEndMs(y, 11, 30) };
  }
  if (text === 'winter') {
    return { dateFromMs: localDayStartMs(y, 12, 1), dateToMs: localDayEndMs(y, 12, 31) };
  }

  const summer = text.match(/^summer (\d{4})$/);
  if (summer) {
    const year = Number(summer[1]);
    return { dateFromMs: localDayStartMs(year, 6, 1), dateToMs: localDayEndMs(year, 8, 31) };
  }

  return null;
}

/** US Thanksgiving — fourth Thursday of November. */
function thanksgivingRange(year: number): DateRangeMs {
  const nov1 = new Date(year, 10, 1);
  const day = nov1.getDay();
  const firstThu = day <= 4 ? 5 - day : 12 - day;
  const thanksgiving = firstThu + 21;
  return {
    dateFromMs: localDayStartMs(year, 11, thanksgiving),
    dateToMs: localDayEndMs(year, 11, thanksgiving),
  };
}

export function parseNaturalDatePhrase(
  phrase: string,
  referenceDate: Date = new Date(),
): DateRangeMs | null {
  const text = phrase.trim().toLowerCase();
  if (!text) return null;

  const relative = parseRelativeDateRange(text, referenceDate);
  if (relative) return relative;

  const betweenYears = text.match(/^between\s+(\d{4})\s+and\s+(\d{4})$/);
  if (betweenYears) {
    const y1 = Number(betweenYears[1]);
    const y2 = Number(betweenYears[2]);
  const lo = Math.min(y1, y2);
  const hi = Math.max(y1, y2);
    return { dateFromMs: localDayStartMs(lo, 1, 1), dateToMs: localDayEndMs(hi, 12, 31) };
  }

  const thanksgivingYear = text.match(/^thanksgiving(?:\s+(\d{4}))?$/);
  if (thanksgivingYear) {
    const year = thanksgivingYear[1]
      ? Number(thanksgivingYear[1])
      : referenceDate.getFullYear();
    return thanksgivingRange(year);
  }

  if (text === "new year's eve" || text === 'new years eve') {
    const y = referenceDate.getFullYear();
    return { dateFromMs: localDayStartMs(y, 12, 31), dateToMs: localDayEndMs(y, 12, 31) };
  }

  const christmasYear = text.match(/^christmas(?:\s+(\d{4}))?$/);
  if (christmasYear) {
    const year = christmasYear[1]
      ? Number(christmasYear[1])
      : referenceDate.getFullYear();
    return { dateFromMs: localDayStartMs(year, 12, 25), dateToMs: localDayEndMs(year, 12, 25) };
  }

  const inYear = text.match(/^(?:from|in|during)\s+(\d{4})$/);
  if (inYear) {
    const year = Number(inYear[1]);
    return { dateFromMs: localDayStartMs(year, 1, 1), dateToMs: localDayEndMs(year, 12, 31) };
  }

  return null;
}

export function parseAgentDateRangeArgs(
  args: Record<string, unknown>,
  referenceDate: Date = new Date(),
): DateRangeMs | { error: string } {
  if (args.clearDate === true) {
    return {};
  }

  if (typeof args.relativeDate === 'string' && args.relativeDate.trim()) {
    const relative = parseRelativeDateRange(args.relativeDate, referenceDate);
    if (relative) return relative;
    return { error: `Unrecognized relative date "${args.relativeDate}".` };
  }

  if (typeof args.date === 'string' && args.date.trim()) {
    const p = parseIsoDateLocal(args.date);
    if (!p) return { error: `Invalid date "${args.date}". Use YYYY-MM-DD.` };
    return {
      dateFromMs: localDayStartMs(p.y, p.m, p.d),
      dateToMs: localDayEndMs(p.y, p.m, p.d),
    };
  }

  const fromStr = typeof args.dateFrom === 'string' ? args.dateFrom.trim() : '';
  const toStr = typeof args.dateTo === 'string' ? args.dateTo.trim() : '';
  if (fromStr || toStr) {
    const range: DateRangeMs = {};
    if (fromStr) {
      const p = parseIsoDateLocal(fromStr);
      if (!p) return { error: `Invalid dateFrom "${fromStr}". Use YYYY-MM-DD.` };
      range.dateFromMs = localDayStartMs(p.y, p.m, p.d);
    }
    if (toStr) {
      const p = parseIsoDateLocal(toStr);
      if (!p) return { error: `Invalid dateTo "${toStr}". Use YYYY-MM-DD.` };
      range.dateToMs = localDayEndMs(p.y, p.m, p.d);
    }
    if (
      range.dateFromMs !== undefined &&
      range.dateToMs !== undefined &&
      range.dateFromMs > range.dateToMs
    ) {
      return { error: 'dateFrom must be on or before dateTo.' };
    }
    return range;
  }

  const year = typeof args.year === 'number' ? Math.floor(args.year) : undefined;
  if (year !== undefined) {
    if (year < 1970 || year > 2100) {
      return { error: 'year must be between 1970 and 2100.' };
    }
    const month = typeof args.month === 'number' ? Math.floor(args.month) : undefined;
    if (month !== undefined) {
      if (month < 1 || month > 12) return { error: 'month must be 1–12.' };
      const lastDay = new Date(year, month, 0).getDate();
      return {
        dateFromMs: localDayStartMs(year, month, 1),
        dateToMs: localDayEndMs(year, month, lastDay),
      };
    }
    return {
      dateFromMs: localDayStartMs(year, 1, 1),
      dateToMs: localDayEndMs(year, 12, 31),
    };
  }

  return { error: 'Specify date, dateFrom/dateTo, or year (optionally with month).' };
}

export function describeDateRange(range: DateRangeMs): string {
  const fmt = (ms: number) =>
    new Date(ms).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  if (range.dateFromMs !== undefined && range.dateToMs !== undefined) {
    const sameDay =
      localDayStartMs(
        new Date(range.dateFromMs).getFullYear(),
        new Date(range.dateFromMs).getMonth() + 1,
        new Date(range.dateFromMs).getDate(),
      ) ===
      localDayStartMs(
        new Date(range.dateToMs).getFullYear(),
        new Date(range.dateToMs).getMonth() + 1,
        new Date(range.dateToMs).getDate(),
      );
    if (sameDay) return fmt(range.dateFromMs);
    return `${fmt(range.dateFromMs)} – ${fmt(range.dateToMs)}`;
  }
  if (range.dateFromMs !== undefined) return `from ${fmt(range.dateFromMs)}`;
  if (range.dateToMs !== undefined) return `through ${fmt(range.dateToMs)}`;
  return 'any date';
}
