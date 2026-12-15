import { dayDate, shortDate, type Itinerary, type When } from "@gadaboo/rules";

/** An activity's fixed dates in words: "On May 3", "May 1 to May 5", "Usually Sat, Sun". */
export function whenText(when: When | null | undefined): string | null {
  if (!when) return null;
  if ("on" in when) return `On ${shortDate(when.on)}`;
  if ("from" in when) return `${shortDate(when.from)} to ${shortDate(when.to)}`;
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return `Usually ${when.weekdays.map((d) => names[d] ?? d).join(", ")}`;
}

/** Where the activity sits in the itinerary, if it's planned on a day. */
export function plannedDay(itinerary: Pick<Itinerary, "days"> | null, activityId: string): string | null {
  const day = itinerary?.days.find((d) => d.items.some((i) => i.activityId === activityId));
  return day ? `Day ${day.index}, ${dayDate(day.date)}` : null;
}
