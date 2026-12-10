import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Mail, MailCheck } from 'lucide-react';
import { useState } from 'react';
import { formatTargetDateDisplay } from './salesOrderDb';
import { thankYouEmailBlockedReason, type ThankYouEmailOrder } from './thankYouEmailActions';

/** Whether the customer has been sent the thank-you / Google review email. */
export function ThankYouEmailBadge({
  sentAt,
  short = false,
  className,
}: {
  sentAt: string | null | undefined;
  /** "Sent" / "Not sent" instead of "Thank-you sent" / "Thank-you not sent". */
  short?: boolean;
  className?: string;
}) {
  if (sentAt) {
    return (
      <Badge
        className={cn(
          'border-emerald-200 bg-emerald-500/10 text-emerald-900 dark:text-emerald-100',
          className,
        )}
        title={`Thank-you email sent ${formatTargetDateDisplay(sentAt)}`}
      >
        <MailCheck data-icon="inline-start" />
        {short ? 'Sent' : 'Thank-you sent'}
      </Badge>
    );
  }

  return (
    <Badge
      variant="outline"
      className={cn('text-muted-foreground', className)}
      title="No thank-you email has been sent"
    >
      {short ? 'Not sent' : 'Thank-you not sent'}
    </Badge>
  );
}

/**
 * Sends the thank-you email by hand. When one was already sent, asks before sending
 * it again.
 */
export function SendThankYouEmailButton({
  order,
  disabled = false,
  iconOnly = false,
  onSend,
}: {
  order: ThankYouEmailOrder;
  disabled?: boolean;
  iconOnly?: boolean;
  onSend: (resend: boolean) => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const blockedReason = thankYouEmailBlockedReason(order);
  const alreadySent = Boolean(order.thank_you_email_sent_at);
  const label = alreadySent ? 'Send thank-you email again' : 'Send thank-you email';

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled || blockedReason !== null}
        title={blockedReason ?? label}
        aria-label={`${label} for order ${order.id}`}
        onClick={() => (alreadySent ? setConfirmOpen(true) : onSend(false))}
      >
        <Mail className={cn('h-4 w-4', !iconOnly && 'mr-2')} />
        {iconOnly ? null : alreadySent ? 'Send again' : 'Send thank-you'}
      </Button>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Send the thank-you email again?</AlertDialogTitle>
            <AlertDialogDescription>
              Order #{order.id} was already sent one on{' '}
              {formatTargetDateDisplay(order.thank_you_email_sent_at)}. The customer (
              {order.customer_email}) will get a second copy.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Don&apos;t send</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmOpen(false);
                onSend(true);
              }}
            >
              Send again
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
