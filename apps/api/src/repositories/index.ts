import type { GraphClient } from "../db/graph";
import { activitiesRepository } from "./activities";
import { calendarRepository } from "./calendar";
import { cameraRepository } from "./camera";
import { changeSetsRepository } from "./changesets";
import { chatRepository } from "./chat";
import { catalogueRepository } from "./catalogue";
import { citiesRepository } from "./cities";
import { clicksRepository } from "./clicks";
import { dataRepository } from "./data";
import { expensesRepository } from "./expenses";
import { explorerRepository } from "./explorer";
import { flightsRepository } from "./flights";
import { fxRepository } from "./fx";
import { guidesRepository } from "./guides";
import { graphRepository } from "./graph";
import { inboxRepository } from "./inbox";
import { ideasRepository } from "./ideas";
import { climateRepository } from "./climate";
import { mediaRepository } from "./media";
import { nearbyRepository } from "./nearby";
import { notifyRepository } from "./notify";
import { placesRepository } from "./places";
import { recommendRepository } from "./recommend";
import { remindersRepository } from "./reminders";
import { routesRepository } from "./routes";
import { searchRepository } from "./search";
import { setupRepository } from "./setup";
import { sharesRepository } from "./shares";
import { stayRepository } from "./stay";
import { instagramRepository } from "./instagram";
import { telegramRepository } from "./telegram";
import { todosRepository } from "./todos";
import { travelRepository } from "./travel";
import { tripsRepository } from "./trips";
import { accessRepository, usersRepository } from "./users";
import { watchesRepository } from "./watches";
import { tasteRepository } from "./taste";
import { guestsRepository } from "./guests";
import { bookingRecordsRepository } from "./booking-records";

/** One repository per aggregate; nothing outside this folder writes Cypher. */
export function createRepositories(db: GraphClient) {
  return {
    users: usersRepository(db),
    access: accessRepository(db),
    trips: tripsRepository(db),
    routes: routesRepository(db),
    activities: activitiesRepository(db),
    cities: citiesRepository(db),
    clicks: clicksRepository(db),
    explorer: explorerRepository(db),
    expenses: expensesRepository(db),
    graph: graphRepository(db),
    inbox: inboxRepository(db),
    places: placesRepository(db),
    climate: climateRepository(db),
    media: mediaRepository(db),
    notify: notifyRepository(db),
    ideas: ideasRepository(db),
    calendar: calendarRepository(db),
    camera: cameraRepository(db),
    flights: flightsRepository(db),
    fx: fxRepository(db),
    catalogue: catalogueRepository(db),
    data: dataRepository(db),
    search: searchRepository(db),
    recommend: recommendRepository(db),
    reminders: remindersRepository(db),
    stay: stayRepository(db),
    setup: setupRepository(db),
    telegram: telegramRepository(db),
    instagram: instagramRepository(db),
    todos: todosRepository(db),
    watches: watchesRepository(db),
    changeSets: changeSetsRepository(db),
    guides: guidesRepository(db),
    shares: sharesRepository(db),
    nearby: nearbyRepository(db),
    taste: tasteRepository(db),
    guests: guestsRepository(db),
    chat: chatRepository(db),
    bookingRecords: bookingRecordsRepository(db),
    travel: travelRepository(db),
  };
}

export type Repositories = ReturnType<typeof createRepositories>;
export type { StoredLeg, StoredRoute, StoredStay, StoredStop } from "./routes";
