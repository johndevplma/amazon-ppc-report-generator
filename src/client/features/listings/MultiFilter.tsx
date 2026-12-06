import { Check, ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { FilterOption } from './filters';

/** Lists longer than this get a search box. */
const SEARCH_FROM = 8;

/**
 * A filter where several values can be picked. Nothing picked = all. The popover stays open while toggling, so
 * several values can be picked in one go; Escape or a click outside closes it.
 */
export function MultiFilter({
  label,
  allLabel,
  pluralLabel,
  options,
  selected,
  onToggle,
  onClear,
}: {
  /** Accessible name, e.g. "Filter by store". */
  label: string;
  /** Trigger text when nothing is picked, e.g. "All stores". */
  allLabel: string;
  /** Trigger text prefix when several are picked, e.g. "Stores" -> "Stores · 3". */
  pluralLabel: string;
  options: FilterOption[];
  selected: string[];
  /** Adds or removes one value. Applied to the current state (not this render's `selected`), so quick toggles in a
   * row (keyboard) never drop an earlier pick. */
  onToggle: (value: string) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const picked = new Set(selected);
  // Values in the URL that no longer exist (e.g. after a sync) are ignored for display.
  const pickedOptions = options.filter((o) => picked.has(o.value));
  const active = pickedOptions.length > 0;
  const text =
    pickedOptions.length === 0
      ? allLabel
      : pickedOptions.length === 1
        ? pickedOptions[0]!.label
        : `${pluralLabel} · ${pickedOptions.length}`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          role="combobox"
          aria-expanded={open}
          aria-label={active ? `${label}: ${pickedOptions.map((o) => o.label).join(', ')}` : label}
          className={cn(
            'h-8 max-w-56 min-w-0 justify-between gap-1.5 bg-card font-normal',
            active && 'border-primary/40 bg-info-soft text-accent-foreground hover:bg-info-soft',
          )}
        >
          <span className="truncate">{text}</span>
          <ChevronDown aria-hidden className="size-4 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        {/* Plain substring match on the label (cmdk's default fuzzy match finds "Shadow Hill Goods" for "shd"). */}
        <Command filter={(value, search) => (value.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()) ? 1 : 0)}>
          {options.length > SEARCH_FROM ? <CommandInput placeholder={`Search ${pluralLabel.toLocaleLowerCase()}…`} /> : null}
          <CommandList className="max-h-72">
            <CommandEmpty>No match.</CommandEmpty>
            <CommandGroup>
              {options.map((o) => {
                const on = picked.has(o.value);
                return (
                  <CommandItem
                    key={o.value}
                    // cmdk filters on `value`: the label, plus the raw value after a tab to keep it unique.
                    value={`${o.label}\t${o.value}`}
                    onSelect={() => onToggle(o.value)}
                    aria-checked={on}
                    role="option"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'grid size-4 shrink-0 place-items-center rounded-[4px] border border-input',
                        on && 'border-primary bg-primary text-primary-foreground',
                      )}
                    >
                      {on ? <Check className="size-3 text-current" /> : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{o.label}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{o.count}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
          {active ? (
            <div className="border-t p-1">
              <Button variant="ghost" size="sm" className="w-full justify-center text-muted-foreground" onClick={onClear}>
                Clear {pluralLabel.toLocaleLowerCase()}
              </Button>
            </div>
          ) : null}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
