import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowUp, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useAiAssistant } from '@/hooks/useAiAssistant';
import { LONG_CONTEXT_TOKENS } from '@/lib/ai/models';
import { formatTokens, formatUsd } from './format';

export function Composer() {
  const { scope, busy, send, stop, usage, newChat } = useAiAssistant();
  const [text, setText] = useState('');
  const canSend = !!scope && !busy && text.trim().length > 0;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    send(text);
    setText('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <form onSubmit={submit} className="space-y-1.5 border-t p-3">
      {usage.contextTokens > LONG_CONTEXT_TOKENS && (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          This chat is long, so each message costs more.{' '}
          <button type="button" className="underline underline-offset-2" onClick={newChat}>
            Start a new chat
          </button>{' '}
          for unrelated work.
        </p>
      )}
      <div className="relative">
        <Textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={scope ? 'Ask the assistant… (Shift+Enter for a new line)' : 'Choose a scope first'}
          disabled={!scope}
          rows={3}
          className="max-h-48 min-h-[72px] resize-none pr-11 text-sm"
          aria-label="Message to the AI assistant"
        />
        <div className="absolute bottom-2 right-2">
          {busy ? (
            <Button type="button" size="icon-sm" variant="secondary" onClick={stop} aria-label="Stop">
              <Square className="fill-current" />
            </Button>
          ) : (
            <Button type="submit" size="icon-sm" disabled={!canSend} aria-label="Send">
              <ArrowUp />
            </Button>
          )}
        </div>
      </div>
      <p className="text-right text-[11px] tabular-nums text-muted-foreground">
        {formatTokens(usage.inputTokens)} in · {formatTokens(usage.outputTokens)} out · {formatUsd(usage.costUsd)}
      </p>
    </form>
  );
}
