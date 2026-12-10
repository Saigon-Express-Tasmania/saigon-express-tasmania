import { useEffect, useRef } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAiAssistant } from '@/hooks/useAiAssistant';
import { ChatLine } from './ChatTranscript';
import { ProposalCard } from './ProposalCard';

function EmptyState() {
  const { scope, scopes, setScope, send } = useAiAssistant();
  if (!scope) {
    return (
      <div className="space-y-3 p-4 text-sm">
        <p className="text-muted-foreground">
          Choose what the assistant works on. A scope gives it only the tools and knowledge it needs, which keeps
          chats fast and cheap.
        </p>
        {scopes.map((option) => (
          <button
            key={option.id}
            type="button"
            className="w-full rounded-lg border p-3 text-left transition-colors hover:bg-muted"
            onClick={() => setScope(option.id)}
          >
            <p className="font-medium">{option.label}</p>
            <p className="text-xs text-muted-foreground">{option.description}</p>
          </button>
        ))}
      </div>
    );
  }
  return (
    <div className="space-y-3 p-4 text-sm">
      <div className="flex items-center gap-2 font-medium">
        <Sparkles className="h-4 w-4 text-violet-600" />
        {scope.label}
      </div>
      <p className="text-muted-foreground">{scope.description}</p>
      <div className="space-y-1.5">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Try</p>
        {scope.examples.map((example) => (
          <Button
            key={example}
            variant="outline"
            size="sm"
            className="h-auto w-full justify-start whitespace-normal py-1.5 text-left font-normal"
            onClick={() => send(example)}
          >
            {example}
          </Button>
        ))}
      </div>
    </div>
  );
}

export function MessageList() {
  const { items, status, busy, proposals, proposalBusy, applyProposal, rejectProposal, undoProposal } =
    useAiAssistant();
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  useEffect(() => {
    const element = scrollRef.current;
    if (element && stickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [items, status, proposals]);

  const renderProposal = (proposalId: string) => {
    const set = proposals[proposalId];
    if (!set) return null;
    return (
      <ProposalCard
        set={set}
        busy={proposalBusy[proposalId]}
        onApply={(keys) => void applyProposal(proposalId, keys)}
        onReject={() => void rejectProposal(proposalId)}
        onUndo={() => void undoProposal(proposalId)}
      />
    );
  };

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-y-auto"
      onScroll={(event) => {
        const element = event.currentTarget;
        stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
      }}
    >
      {items.length === 0 ? (
        <EmptyState />
      ) : (
        <div className="space-y-4 p-3">
          {items.map((item) => (
            <ChatLine key={item.id} item={item} renderProposal={renderProposal} />
          ))}
          {busy && status && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {status}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
