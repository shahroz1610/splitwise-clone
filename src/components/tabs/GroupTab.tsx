"use client";

import { Settings, Tag, Trash2 } from "lucide-react";
import { InviteCard } from "../Invite";
import { DELETED, usePlaces } from "../places";
import { useGroup } from "../store";
import { Button, Card, CardRule, Row, SectionTitle } from "../ui";
import { Entries } from "./ActivityTab";

/** How many of the latest changes are here. */
const LATEST = 5;

/** What's about the group itself, and the way to its other views. */
export function GroupTab() {
  const { state } = useGroup();
  const { go } = usePlaces();
  const { categories, activity } = state!;
  const deleted = <Row icon={<Trash2 size={20} aria-hidden />} title="Deleted items" detail="Expenses and payments you can restore" chevron onClick={() => go(DELETED)} />;
  return (
    <div className="max-w-2xl space-y-6">
      <InviteCard />
      <Card className="overflow-hidden @2xl:hidden">
        <Row icon={<Settings size={20} aria-hidden />} title="Settings" detail="Name, currency, notifications, import and export" chevron onClick={() => go("settings")} />
        <CardRule />
        <Row icon={<Tag size={20} aria-hidden />} title="Categories" detail={`${categories.length} to file expenses under`} chevron onClick={() => go("categories")} />
        <CardRule />
        {deleted}
      </Card>
      {activity.length > 0 && (
        <section>
          <SectionTitle
            as="h3"
            className="mb-2"
            action={
              <Button size="sm" variant="ghost" className="-mr-2 text-link" onClick={() => go("activity")}>
                All activity
              </Button>
            }
          >
            Latest changes
          </SectionTitle>
          {/* Three of them without that much room. */}
          <div className="@max-2xl:[&_li:nth-child(3)]:border-b-0 @max-2xl:[&_li:nth-child(n+4)]:hidden">
            <Entries list={activity.slice(0, LATEST)} />
          </div>
        </section>
      )}
      {/* With more room the other two are in a list next to this. */}
      <Card className="hidden overflow-hidden @2xl:block">{deleted}</Card>
    </div>
  );
}
