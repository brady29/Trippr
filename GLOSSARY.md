# Gadaboo

Gadaboo plans a group trip: the cities, how the group travels between them, where they stay, what they do, and what it costs.

## Trips and routes

**Trip**:
A group's journey, with its **Members**, **Trip shape**, start date, optional home-by date, home city, travellers and **Comfort style**.
_Avoid_: Journey, holiday

**Trip shape**:
What kind of **Trip** it is: a tour of several places, a stay in one place (a resort, a cabin, a city break) or a day trip out and back the same day. A Trip with none is a tour. It decides what the Trip's pages put first, never how its **Routes** are stored.
_Avoid_: Trip type, mode

**Member**:
A person on a **Trip**, as an owner, editor or viewer.
_Avoid_: User, participant (when the trip role matters)

**Route**:
One candidate plan for a **Trip**: an ordered list of **Stops**. A Trip can hold several Routes.
_Avoid_: Itinerary (that is the day-by-day view), plan

**Current route**:
The **Route** the group has marked current, or the Trip's first Route if none is marked.

**Stop**:
A city on a **Route**, with its nights and how the group arrives. Its dates are always worked out from the order and nights, never stored.
_Avoid_: Destination, leg

**Day stop**:
A **Stop** with no nights: the group visits and moves on, or goes home, the same day. It owns its day in the itinerary when no Stop sleeps there.

**Route draft**:
A **Route** with nothing worked out yet: Stops in order, their **Legs**, **Stays** and planned **Ideas**, plus the home Legs and the Trip's settings.

**Route view**:
A **Route** as a Member sees it, with dates, **Checks**, **Budget** and **Estimate** worked out from the **Route draft**. Working it out again changes nothing.

**Route edit**:
One change to a **Route**'s structure (Stops, nights, Legs, Stays, plans) that can be shown as a **Preview** and is sent with the Route's version.

**Preview**:
The **Route view** after a **Route edit** and before the server confirms it.

## Travel

**Leg**:
One piece of travel arriving at a **Stop** or taking the group home: a flight, high-speed train, train, boat or road trip. An idea until chosen, then booked.
_Avoid_: Segment, trip

**Leg label**:
The one name a **Leg** goes by in **Checks**, **Anchors** and **Next to book**, such as "Flight AC 123", or "Flight Tokyo → Kyoto" when it has no number.

**Hub**:
An airport or station a **Leg** leaves from or arrives at.

**Link**:
A researched way to travel between two cities, with its mode, ride time and cost.
_Avoid_: Connection, edge

**Leg estimate**:
How long and how much it takes to travel between two places by one mode, for the Trip's travellers and **Cabin**.

**Door to door**:
Travel time from city centre to city centre, including getting to and through the **Hub**.

**Ride time**:
Time on the plane, train, boat or road only.

**Evidence**:
Anything better than a rough formula that is known about a **Leg**: a **Ticket**, a **Live fare** or a **Link**.

**Ticket**:
A price the group entered or booked for a **Leg**. It is used exactly, never scaled.

**Live fare**:
The latest cheapest economy fare found for a pair of airports. A quote, not a commitment.

**Cabin**:
The flight level of the **Comfort style**, which scales modelled flight prices.

## Places and ideas

**Area**:
A neighbourhood in a city where the group might stay, which they vote on.

**Stay**:
A hotel attached to a **Stop**, shortlisted, chosen or booked.
_Avoid_: Booking (when only the hotel is meant)

**Idea**:
A thing to do in a city, kept in the Trip's shared library, voted and commented on, and planned at a **Stop** on a day.
_Avoid_: Activity (in prose), attraction

**Same idea**:
An **Idea** in the same city with the same link, or the same title once accents, case and punctuation are ignored.

**Must-do**:
A dated **Idea** the plan has to keep.

**Missed must-do**:
A **Must-do** that can't go on the Route, because it falls outside the dates or its city is unknown.

**Found place**:
The real place behind a link, with its website, ticket links and map pin. It fills gaps and never moves a pin a person placed.

## Checks and money

**Check**:
A rule's verdict on a **Route**, such as visa days, a booking off its dates or missing the home-by date, with a level.

**Anchor**:
A date the plan must keep because something is booked.

**Trade**:
A change of nights at another **Stop** that keeps every **Anchor**.

**Fix**:
A one-click remedy for a **Check**.

**Next to book**:
What the group should book next, ranked by risk.

**Comfort style**:
The group's levels for stays, food, activities and flights, which set the **Estimate**.

**Estimate**:
What the Trip is likely to cost per person and for the group, from the **Comfort style**, overridden wherever there is **Known money**.

**Budget**:
The money the group has entered or committed so far, against their target.

**Known money**:
Amounts that are booked or entered. Only the modelled rest of the **Estimate** can move.

**Pace**:
Relaxed, balanced or packed, which sets nights per city.

## Changing a trip

**Member action**:
One change to a **Trip** made as a specific **Member**, under exactly the rules that Member would face by hand, whoever started it: a person, the **Inbox**, the **Assistant** or **Trip setup**.

**Laying out a route**:
Writing a planned list of **Stops**, with their **Must-dos** planned on the right day, onto a **Route**.

## Trip setup

**Trip setup**:
Turning the group's quiz answers into a first **Route**, plus **Areas** and **Ideas**.

**Setup answers**:
The five-step quiz plus the **Must-dos**, saved on the Trip.

**Setup run**:
One attempt at **Trip setup**, with one deadline. At most one runs per Trip.

**Planner**:
What chooses cities, stays, ideas and tips during **Trip setup**: the AI or the rules.

**Plan**:
The **Planner**'s answer before dates: cities with nights, stays, ideas, tips and a summary.

**Fallback**:
The rules **Planner** standing in when the AI can't plan or plans nothing usable, reported with a reason.

**Layout**:
A **Plan** fitted to the Trip's dates and to places Gadaboo knows, with every **Must-do** placed or missed.

**Progress steps**:
The six stages of a **Setup run** shown to the group. They only move forward.

## Inbox and Assistant

**Inbox**:
Where forwarded emails, photos and shared links arrive, to be read into **Suggestions**.

**Suggestion**:
A **Leg**, **Stay**, **Idea** or expense read from an Inbox item, waiting to be accepted onto the Trip.

**Assistant**:
The Trip's question-and-answer helper, which can offer **Proposals**.
_Avoid_: Chatbot, Ask (as a noun)

**Proposal**:
A change the **Assistant** suggests, which a Member applies or dismisses. It goes **Stale** when the **Route** changes first.

**Stale**:
A **Proposal** whose **Route** moved on, or was deleted, before it was applied.

**Source**:
A page or place the AI's web or map search actually showed. The only thing a link from the AI may be trusted on.
