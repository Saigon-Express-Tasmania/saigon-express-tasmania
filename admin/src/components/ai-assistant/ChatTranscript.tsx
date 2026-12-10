import type { ReactNode } from 'react';
import { AlertCircle, Check, Info, Loader2 } from 'lucide-react';
import { Streamdown } from 'streamdown';
import 'streamdown/styles.css';
import type { AssistantItem, ChatItem, ToolItem } from '@/lib/ai/chat-items';
import { cn } from '@/lib/utils';

function AssistantBubble({ item }: { item: AssistantItem }) {
  return (
    <div className="space-y-1.5">
      {item.thinking && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none list-none">
            <span className="underline decoration-dotted underline-offset-2">
              {item.streaming && !item.text ? 'Thinking…' : 'Thinking'}
            </span>
          </summary>
          <p className="mt-1 whitespace-pre-wrap border-l-2 pl-2 leading-relaxed">{item.thinking}</p>
        </details>
      )}
      {item.text && (
        <div className="text-sm leading-relaxed [&_table]:text-xs">
          <Streamdown mode={item.streaming ? 'streaming' : 'static'} isAnimating={item.streaming}>
            {item.text}
          </Streamdown>
        </div>
      )}
    </div>
  );
}

function ToolLine({ item, proposal }: { item: ToolItem; proposal: ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="flex items-start gap-1.5 text-xs text-muted-foreground">
        {item.status === 'running' ? (
          <Loader2 className="mt-px h-3.5 w-3.5 shrink-0 animate-spin" />
        ) : item.status === 'error' ? (
          <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0 text-amber-600" />
        ) : (
          <Check className="mt-px h-3.5 w-3.5 shrink-0 text-emerald-600" />
        )}
        <span className="min-w-0">
          <span className="font-medium text-foreground/80">{item.label}</span>
          {item.summary && <span> · {item.summary}</span>}
        </span>
      </div>
      {proposal}
    </div>
  );
}

export function ChatLine({
  item,
  renderProposal,
}: {
  item: ChatItem;
  renderProposal: (proposalId: string) => ReactNode;
}) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="flex justify-end">
          <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground">
            {item.text}
          </p>
        </div>
      );
    case 'assistant':
      return <AssistantBubble item={item} />;
    case 'tool':
      return <ToolLine item={item} proposal={item.proposalId ? renderProposal(item.proposalId) : null} />;
    case 'notice':
      return (
        <p
          className={cn(
            'flex gap-1.5 rounded-md px-2 py-1.5 text-xs',
            item.tone === 'error' ? 'bg-destructive/10 text-destructive' : 'bg-muted text-muted-foreground',
          )}
        >
          {item.tone === 'error' ? <AlertCircle className="h-3.5 w-3.5 shrink-0" /> : <Info className="h-3.5 w-3.5 shrink-0" />}
          <span>{item.text}</span>
        </p>
      );
  }
}
