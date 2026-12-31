/**
 * What Telegram suggests when somebody types "/" in the bot's chat.
 *
 * The list lives on Telegram's side and used to be typed into BotFather by
 * hand, which meant it stopped at whatever the bot could do on the day somebody
 * last had the patience: by the time it was noticed, more than half the commands
 * were missing. It is kept here instead, and `ensureCommandsListed` sends it
 * whenever Telegram's copy differs.
 *
 * The order is the order shown, so what is needed on the road comes first and
 * the once-a-trip maintenance last. `/start` and `/usetrip` are left out on
 * purpose: they still work, but `/help` and `/trips` say the same thing better.
 */

export interface CommandEntry {
  command: string;
  description: string;
}

const COMMANDS: CommandEntry[] = [
  { command: "trip", description: "Status and buttons for everything" },
  { command: "day", description: "Pick the day uploads land on" },
  { command: "nextday", description: "Move on to the next day" },
  { command: "previousday", description: "Go back one day" },
  { command: "note", description: "Add a journal entry: /note your text" },
  { command: "route", description: "GPX of the next 130 km, or /route 150" },
  { command: "supermarkt", description: "Shops on the road ahead, or /supermarkt 25" },
  { command: "pack", description: "Packing list: view, add, change, remove" },
  { command: "undo", description: "Remove the last thing added" },
  { command: "manage", description: "Browse the trip and delete anything on it" },
  { command: "replace", description: "Swap a photo, keep caption and place" },
  { command: "livephoto", description: "Match a Live Photo's video to its photo" },
  { command: "clearday", description: "Empty a day: notes, photos and tracks" },
  { command: "delete", description: "Reply to a message of mine to remove that item" },
  { command: "trips", description: "Switch to another trip" },
  { command: "newtrip", description: "New trip: /newtrip Name | 2026-08-01" },
  { command: "renametrip", description: "Rename the trip: /renametrip New name" },
  { command: "dates", description: "Change dates: /dates 2026-08-01 | 2026-08-12" },
  { command: "reminders", description: "Nightly reminder on or off" },
  { command: "endtrip", description: "Mark the trip finished, pages stay" },
  { command: "deletetrip", description: "Delete a trip and its photos forever" },
  { command: "regeneratelink", description: "New family link, the old one stops working" },
  { command: "mypage", description: "Your permanent page with all trips" },
  { command: "newmypage", description: "New link for your permanent page" },
  { command: "archive", description: "Download the trip as a file" },
  { command: "invite", description: "Invite code for a friend, valid 7 days" },
  { command: "merge", description: "Merge Komoot tours: /merge \"Name\" url1 url2" },
  { command: "mergegpx", description: "Merge recent GPX uploads: /mergegpx \"Name\"" },
  { command: "refreshplan", description: "Re-sync the plan after editing in Komoot" },
  { command: "refreshtracks", description: "Keep older Komoot days as recorded" },
  { command: "refreshweather", description: "Fill in weather and wind for older days" },
  { command: "refreshphotos", description: "Pin photos that arrived before their track" },
  { command: "compressphotos", description: "Shrink oversized older photos" },
  { command: "diag", description: "Buttons not responding? Check the connection" },
  { command: "help", description: "Everything the bot can do" },
];

const LIVE: CommandEntry = { command: "live", description: "What the live banner is showing" };

/** A switched-off feature is not suggested, for the reason `helpText` leaves it out. */
export function commandList(liveTracking: boolean): CommandEntry[] {
  return liveTracking ? [...COMMANDS, LIVE] : COMMANDS;
}
