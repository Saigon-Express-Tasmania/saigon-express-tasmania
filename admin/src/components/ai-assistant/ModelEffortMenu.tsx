import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAiAssistant } from '@/hooks/useAiAssistant';
import { CHAT_MODELS, EFFORTS, chatModelLabel, effortLabel } from '@/lib/ai/models';

/** One dropdown for the chat model and its effort level. */
export function ModelEffortMenu() {
  const { model, setModel, effort, setEffort, busy } = useAiAssistant();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={busy} className="min-w-0">
          <span className="truncate">
            {chatModelLabel(model)} · {effortLabel(effort).toLowerCase()}
          </span>
          <ChevronDown className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel>Model</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={model} onValueChange={setModel}>
          {CHAT_MODELS.map((option) => (
            <DropdownMenuRadioItem key={option.id} value={option.id} className="items-start">
              <div className="space-y-0.5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-medium">{option.label}</span>
                  <span className="text-xs text-muted-foreground">
                    ${option.inputPrice} / ${option.outputPrice} per M
                  </span>
                </div>
                <p className="text-xs leading-snug text-muted-foreground">{option.description}</p>
              </div>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Effort</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={effort} onValueChange={setEffort}>
          {EFFORTS.map((option) => (
            <DropdownMenuRadioItem key={option.id} value={option.id}>
              <div className="flex w-full items-baseline justify-between gap-3">
                <span>{option.label}</span>
                <span className="text-xs text-muted-foreground">{option.description}</span>
              </div>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
