import {
  Baby,
  BedDouble,
  Beer,
  Bike,
  BookOpen,
  Briefcase,
  Bus,
  Car,
  Coffee,
  Dumbbell,
  Film,
  Fuel,
  Gamepad2,
  Gift,
  GraduationCap,
  HeartPulse,
  Home,
  Lightbulb,
  type LucideIcon,
  Music,
  PawPrint,
  PiggyBank,
  Plane,
  Receipt,
  Shirt,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Sofa,
  Tag,
  Ticket,
  TrainFront,
  Utensils,
  Wifi,
  Wrench,
} from "lucide-react";

/** Where expenses go when their category is removed, so it can be renamed but not removed itself. */
export const GENERAL = "general";
export const MAX_CATEGORIES = 40;
export const DEFAULT_ICON = "tag";

/** The icons a category can have, by the name that's stored. Names may be added but not changed. */
export const CATEGORY_ICONS: Record<string, LucideIcon> = {
  tag: Tag,
  receipt: Receipt,
  utensils: Utensils,
  coffee: Coffee,
  beer: Beer,
  "shopping-cart": ShoppingCart,
  "shopping-bag": ShoppingBag,
  shirt: Shirt,
  home: Home,
  sofa: Sofa,
  wrench: Wrench,
  lightbulb: Lightbulb,
  wifi: Wifi,
  smartphone: Smartphone,
  car: Car,
  fuel: Fuel,
  bus: Bus,
  train: TrainFront,
  bike: Bike,
  plane: Plane,
  bed: BedDouble,
  film: Film,
  ticket: Ticket,
  music: Music,
  game: Gamepad2,
  book: BookOpen,
  school: GraduationCap,
  work: Briefcase,
  "heart-pulse": HeartPulse,
  sport: Dumbbell,
  baby: Baby,
  pet: PawPrint,
  gift: Gift,
  savings: PiggyBank,
};

export const isCategoryIcon = (name: unknown): name is string => typeof name === "string" && Object.hasOwn(CATEGORY_ICONS, name);
export const categoryIcon = (name: string): LucideIcon => (isCategoryIcon(name) ? CATEGORY_ICONS[name] : Tag);

/** The colours a category can have, by what to call them. */
export const CATEGORY_COLORS: Record<string, string> = {
  "#71717a": "Grey",
  "#f59e0b": "Amber",
  "#84cc16": "Lime",
  "#6366f1": "Indigo",
  "#eab308": "Yellow",
  "#0ea5e9": "Sky blue",
  "#14b8a6": "Teal",
  "#ec4899": "Pink",
  "#a855f7": "Purple",
  "#ef4444": "Red",
  "#f97316": "Orange",
};

export const MEMBER_COLORS = ["#6366f1", "#10b981", "#f59e0b", "#ef4444", "#0ea5e9", "#a855f7", "#ec4899", "#14b8a6", "#f97316", "#64748b"];

/** A colour nobody in the group has yet, or the next one round once they're all taken. */
export function pickColor(taken: { color: string }[], palette = MEMBER_COLORS): string {
  const used = new Set(taken.map((t) => t.color));
  return palette.find((c) => !used.has(c)) ?? palette[taken.length % palette.length];
}
