import type { ReactNode } from 'react';
import { Maximize2, Minimize2, Sparkles, SquarePen, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAiAssistant } from '@/hooks/useAiAssistant';
import { cn } from '@/lib/utils';
import { Composer } from './Composer';
import { MessageList } from './MessageList';
import { ModelEffortMenu } from './ModelEffortMenu';

function IconButton({
  label,
  onClick,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick} className={className}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/** Right-hand chat panel. Pushes the page aside on large screens and covers it on small ones. */
export function AiAssistantPanel() {
  const { open, setOpen, wide, setWide, scope, scopes, setScope, autoApply, setAutoApply, newChat, items, busy } =
    useAiAssistant();
  if (!open) return null;

  const changeScope = (id: string) => {
    if (
      items.length > 0 &&
      !window.confirm('Changing the scope starts a new chat. This chat stays in the AI log. Continue?')
    ) {
      return;
    }
    setScope(id);
  };

  return (
    <aside
      aria-label="AI assistant"
      className={cn(
        'fixed inset-0 z-50 flex flex-col bg-background',
        'lg:static lg:inset-auto lg:z-auto lg:shrink-0 lg:border-l',
        wide ? 'lg:w-[640px]' : 'lg:w-[420px]',
      )}
    >
      <header className="flex h-16 shrink-0 items-center gap-2 border-b px-3">
        <Sparkles className="h-5 w-5 text-violet-600" />
        <h2 className="font-semibold">AI assistant</h2>
        <Link to="/ai-log" className="ml-1 text-xs text-muted-foreground underline-offset-2 hover:underline">
          Log
        </Link>
        <div className="ml-auto flex items-center gap-0.5">
          <IconButton label="New chat" onClick={newChat}>
            <SquarePen />
          </IconButton>
          <IconButton label={wide ? 'Narrower' : 'Wider'} onClick={() => setWide(!wide)} className="hidden lg:inline-flex">
            {wide ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
          <IconButton label="Close" onClick={() => setOpen(false)}>
            <X />
          </IconButton>
        </div>
      </header>

      <div className="shrink-0 space-y-2 border-b px-3 py-2">
        <div className="flex items-center gap-2">
          <Select value={scope?.id ?? ''} onValueChange={changeScope} disabled={busy}>
            <SelectTrigger size="sm" className="min-w-0 flex-1" aria-label="Scope">
              <SelectValue placeholder="Choose a scope" />
            </SelectTrigger>
            <SelectContent>
              {scopes.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ModelEffortMenu />
        </div>
        <label className="flex cursor-pointer items-center justify-between gap-3 text-xs">
          <span>
            <span className="font-medium">Auto-apply changes</span>
            <span className="block text-muted-foreground">
              {autoApply
                ? 'Changes go live as soon as the assistant makes them. You can still undo them.'
                : 'Off: you review each proposed change before it is saved.'}
            </span>
          </span>
          <Switch checked={autoApply} onCheckedChange={setAutoApply} aria-label="Auto-apply changes" />
        </label>
      </div>

      <MessageList />
      <Composer />
    </aside>
  );
}
