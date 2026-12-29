"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useGroup } from "./store";

/** What a group can show, by what's behind the # of its address, and the place in the navigation it belongs to. */
const VIEWS = {
  expenses: "expenses",
  balances: "balances",
  // Further down on the same page.
  people: "balances",
  insights: "insights",
  group: "group",
  activity: "group",
  settings: "group",
  categories: "group",
} as const;
export type View = keyof typeof VIEWS;
type Place = (typeof VIEWS)[View];

/** The list in Activity of what can be restored. It has an address of its own, so that it can be linked to and Back works. */
export const DELETED = "activity/deleted";
type Address = View | typeof DELETED;

const viewOf = (address: Address): View => (address === DELETED ? "activity" : address);
const isAddress = (name: string): name is Address => Object.hasOwn(VIEWS, name) || name === DELETED;
/** Views that are the same page have the same one. */
const pageOf = (view: View) => (VIEWS[view] === "group" ? view : VIEWS[view]);

interface Places {
  view: View;
  /** The view, or a part of it. */
  address: Address;
  place: Place;
  /** Go somewhere else in the group. If that would lose something on the page, it asks first. */
  go: (to: Address) => void;
}

export const PlacesContext = createContext<Places | null>(null);

/** Where someone is in the group, and how to go somewhere else in it. */
export function usePlaces(): Places {
  const places = useContext(PlacesContext);
  if (!places) throw new Error("usePlaces must be used inside a group");
  return places;
}

const showPeople = () => document.getElementById("people")?.scrollIntoView();

/** `isShown` is whether the page is there, and not still loading. */
export function useHashPlaces(isShown: boolean): Places {
  const { dialog, mayLeave } = useGroup();
  const [address, setAddress] = useState<Address>("expenses");
  const view = viewOf(address);
  // What's open in a dialog stays when the page changes. Anything else that asks is part of the page, and would go with it.
  const mayGo = (to: Address) => pageOf(viewOf(to)) === pageOf(view) || dialog !== null || mayLeave();
  const latest = useRef({ address, mayGo });
  useEffect(() => {
    latest.current = { address, mayGo };
  });
  useEffect(() => {
    const read = () => {
      const name = window.location.hash.slice(1);
      const to = isAddress(name) ? name : "expenses";
      // It's too late to stay, as after Back, so this goes there again.
      if (!latest.current.mayGo(to)) return window.history.pushState(null, "", `#${latest.current.address}`);
      setAddress(to);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  useEffect(() => {
    if (isShown && view === "people") showPeople();
  }, [isShown, view]);
  const go = (to: Address) => {
    if (to === address) return to === "people" ? showPeople() : undefined;
    if (!mayGo(to)) return;
    // Not location.hash: that adds a history entry Next doesn't recognise, so Back from another page would
    // change the URL without changing the screen. With the path, so that a linked expense that isn't there yet doesn't open any more.
    window.history.pushState(null, "", `${window.location.pathname}#${to}`);
    window.scrollTo(0, 0);
    setAddress(to);
  };
  return { view, address, place: VIEWS[view], go };
}
