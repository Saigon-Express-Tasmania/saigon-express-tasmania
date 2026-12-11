import { Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAiAssistant } from '@/hooks/useAiAssistant';
import { cn } from '@/lib/utils';

/** Header button that opens and closes the AI assistant panel. */
export function AiAssistantButton() {
  const { open, setOpen, busy } = useAiAssistant();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={open ? 'secondary' : 'ghost'}
          size="icon"
          className={cn('relative h-10 w-10 rounded-full', open && 'ring-2 ring-violet-400/40')}
          aria-label="AI assistant"
          aria-pressed={open}
          onClick={() => setOpen(!open)}
        >
          <Sparkles className={cn('h-5 w-5 text-violet-600', busy && 'animate-pulse')} />
          {busy && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-violet-500" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end" className="max-w-56">
        <div className="space-y-1">
          <p className="font-medium">AI assistant</p>
          <p className="leading-snug text-background/80">
            Ask for descriptions, photos, price changes and Facebook posts. Changes wait for your review.
          </p>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}
