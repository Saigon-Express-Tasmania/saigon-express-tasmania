-- Thank-you email with a Google review link, sent from the admin when an order is
-- fulfilled (or by hand). The order-thank-you-email Edge Function sends it and stamps
-- thank_you_email_sent_at; the review links live in the google_review_links setting.

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------

alter table public.orders
  add column if not exists thank_you_email_sent_at timestamptz;

comment on column public.orders.thank_you_email_sent_at is
  'When the thank-you / Google review email was last sent to the customer (null = never). Set by the order-thank-you-email Edge Function.';

alter table public.archived_orders
  add column if not exists thank_you_email_sent_at timestamptz;

comment on column public.archived_orders.thank_you_email_sent_at is
  'When the thank-you / Google review email was last sent to the customer (null = never). Copied from orders when archived.';

-- ---------------------------------------------------------------------------
-- orders -> archived_orders
-- ---------------------------------------------------------------------------
-- archive_and_delete_order() and cancel_catering_order() insert the archived copy
-- (same id) from a fixed column list before they delete the order, so copy the
-- new column here instead of redefining both functions.

create or replace function public.copy_thank_you_email_from_order()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.thank_you_email_sent_at is null then
    select o.thank_you_email_sent_at
    into new.thank_you_email_sent_at
    from public.orders as o
    where o.id = new.id;
  end if;
  return new;
end;
$$;

comment on function public.copy_thank_you_email_from_order() is
  'Trigger: an archived order keeps the live order''s thank_you_email_sent_at.';

drop trigger if exists archived_orders_copy_thank_you_email_from_order on public.archived_orders;

create trigger archived_orders_copy_thank_you_email_from_order
  before insert on public.archived_orders
  for each row
  execute function public.copy_thank_you_email_from_order();

-- ---------------------------------------------------------------------------
-- Email template (edit in the admin Emails page, then "Sync to Brevo")
-- ---------------------------------------------------------------------------
-- Reference copy: supabase/emails/order-thank-you.html

insert into public.email_templates (name, subject, html_body, test_data)
values (
  'order_thank_you',
  'Thanks for your order, {{customerName}} – how did we do?',
  $tmpl$<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
  <html xmlns="http://www.w3.org/1999/xhtml" lang="en">
    <head>
      <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <meta name="x-apple-disable-message-reformatting" />
      <meta name="format-detection" content="telephone=no,address=no,email=no,date=no,url=no" />
      <title>
        Thank you for your order
      </title>
      <!--[if mso]>
    <noscript>
      <xml>
        <o:OfficeDocumentSettings>
          <o:PixelsPerInch>96</o:PixelsPerInch>
        </o:OfficeDocumentSettings>
      </xml>
    </noscript>
    <![endif]-->
      <style type="text/css">
        body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
      table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
      img { -ms-interpolation-mode: bicubic; border: 0; outline: none; text-decoration: none; }
      body { margin: 0 !important; padding: 0 !important; width: 100% !important; }
      @media only screen and (max-width: 620px) {
        .email-container { width: 100% !important; }
        .stack-row,
        .stack-row tr {
          display: block !important;
          width: 100% !important;
        }
        .stack-column {
          display: block !important;
          width: 100% !important;
          max-width: 100% !important;
          height: auto !important;
          box-sizing: border-box !important;
        }
        .stack-column-a {
          padding: 0 0 12px 0 !important;
        }
        .stack-column-b {
          padding: 0 0 16px 0 !important;
        }
        .mobile-padding { padding-left: 16px !important; padding-right: 16px !important; }
      }
      </style>
    </head>
    <body style="margin:0;padding:0;background-color:#fcf9f3;color:#333333;font-family:Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
      <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">
        Thanks for choosing {{storeName}}. We&apos;d love to hear how we did.
      </div>
      <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color:#fcf9f3;">
        <tr>
          <td align="center" style="padding:20px 12px;">
            <table role="presentation" class="email-container" border="0" cellpadding="0" cellspacing="0" width="600" style="width:600px;max-width:600px;background-color:#fcf9f3;">
              <!-- Header -->
              <tr>
                <td class="mobile-padding">
                  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                    <tr>
                      <td align="left" valign="top" width="40%">
                        <img src="https://gwjwndshezauqvwnbueh.supabase.co/storage/v1/object/public/saigon-express-tasmania/email-templates/wholesale_account_confirmation/64a2a098-b0ab-447e-8a57-6f70c9fad9e5/logo.png" alt="Saigon Express Logo" style="display:block;max-width: 320px;width: 100%;height:auto;border:0;outline:none;text-decoration:none;" />
                      </td>
                      <td align="right" valign="top" width="60%">
                        <p style="margin:0 0 0px 0;color:#000000;">
                          <strong style="font-weight:bold;color:#222222;">
                            Saigon Express
                            <br />
                            TTH Enterprises Pty Ltd
                          </strong>
                        </p>
                        <p style="margin:0;color:#000000;">
                          Level 2, 86 Collins Street
                          <br />
                          Hobart 7000
                        </p>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
              <!-- Title -->
              <tr>
                <td align="center" class="mobile-padding" style="padding:28px 8px 4px 8px;">
                  <h1 style="margin:0;font-size:24px;line-height:32px;font-weight:800;color:#C8112E;font-family:Helvetica,Arial,sans-serif;">
                    Thank you, {{customerName}}!
                  </h1>
                  <p style="margin:8px 0 0 0;font-size:14px;line-height:20px;color:#666666;font-family:Helvetica,Arial,sans-serif;">
                    Order {{orderId}}
                  </p>
                </td>
              </tr>
              <!-- Message -->
              <tr>
                <td style="padding:20px 0 0 0;">
                  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color:#ffffff;border:1px solid #e5e5e5;border-radius:12px;">
                    <tr>
                      <td class="mobile-padding" style="padding:28px 32px 8px 32px;font-size:15px;line-height:24px;color:#444444;font-family:Helvetica,Arial,sans-serif;">
                        <p style="margin:0 0 14px 0;">
                          Thank you for choosing
                          <strong style="font-weight:bold;color:#222222;">
                            {{storeName}}
                          </strong>
                          for your order. We hope you enjoyed every bite.
                        </p>
                        <p style="margin:0;">
                          If you have a minute, we&apos;d be grateful for a quick Google review. It helps other locals find us and tells our team what we&apos;re doing well.
                        </p>
                      </td>
                    </tr>
                    <tr>
                      <td align="center" style="padding:20px 24px 12px 24px;">
                        <table role="presentation" border="0" cellpadding="0" cellspacing="0">
                          <tr>
                            <td align="center" bgcolor="#8a151b" style="border-radius:25px;background-color:#8a151b;">
                              <!--[if mso]>
                            <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="{{reviewUrl}}" style="height:48px;v-text-anchor:middle;width:260px;" arcsize="50%" stroke="f" fillcolor="#8a151b">
                              <w:anchorlock />
                              <center style="color:#ffffff;font-family:Helvetica,Arial,sans-serif;font-size:16px;font-weight:bold;">Leave a Google review</center>
                            </v:roundrect>
                            <![endif]-->
                              <!--[if !mso]><!-->
                              <a href="{{reviewUrl}}" target="_blank" style="display:inline-block;padding:14px 32px;font-size:16px;line-height:20px;font-weight:bold;color:#ffffff;text-decoration:none;font-family:Helvetica,Arial,sans-serif;border-radius:25px;background-color:#C8112E;">
                                Leave a Google review &rarr;
                              </a>
                              <!--<![endif]-->
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>
                    <tr>
                      <td class="mobile-padding" style="padding:12px 32px 28px 32px;font-size:13px;line-height:20px;color:#666666;font-family:Helvetica,Arial,sans-serif;" align="center">
                        <p style="margin:0;">
                          Something not quite right? Call us on {{contact_phone}} and we&apos;ll make it right.
                        </p>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
              <!-- Sign-off -->
              <tr>
                <td class="mobile-padding" style="padding:20px 8px 24px 8px;font-size:15px;line-height:23px;color:#444444;font-family:Helvetica,Arial,sans-serif;">
                  <p style="margin:0;">
                    See you again soon,
                    <br />
                    <strong style="font-weight:bold;color:#222222;">
                      The Saigon Express team
                    </strong>
                  </p>
                  <p style="margin:8px 0 0 0;font-size:13px;line-height:20px;">
                    <a href="{{siteUrl}}" target="_blank" style="color:#C8112E;text-decoration:none;">
                      saigonexpress.com.au
                    </a>
                  </p>
                </td>
              </tr>
              <!-- Footer -->
              <tr>
                <td style="background-color:#111111;color:#aaaaaa;padding:20px;font-size:12px;line-height:18px;font-family:Helvetica,Arial,sans-serif;">
                  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%">
                    <tr class="stack-row">
                      <td class="stack-column stack-column-a" width="50%" valign="top" style="padding:0 10px 12px 0;">
                        <p style="margin:0 0 8px 0;color:#aaaaaa;">
                          <strong style="color:#ffffff;font-weight:bold;">
                            Saigon Express
                            <br />
                            TTH Enterprises Pty Ltd
                          </strong>
                        </p>
                        <p style="margin:0;color:#aaaaaa;">
                          <strong style="color:#ffffff;font-weight:bold;">
                            ABN/ACN
                          </strong>
                          <br />
                          60 650 289 991
                        </p>
                      </td>
                      <td class="stack-column stack-column-b" width="50%" valign="top" style="padding:0 0 0 10px;">
                        <p style="margin:0 0 8px 0;color:#aaaaaa;">
                          <strong style="color:#ffffff;font-weight:bold;">
                            Business Address
                          </strong>
                          <br />
                          Level 2, 86 Collins Street,
                          <br />
                          Hobart 7000
                        </p>
                        <p style="margin:0;color:#aaaaaa;">
                          <strong style="color:#ffffff;font-weight:bold;">
                            Phone number
                          </strong>
                          <br />
                          {{contact_phone}}
                        </p>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </body>
  </html>$tmpl$,
  '{"customerName":"Alex","orderId":"SE-123456","storeName":"SGE North Hobart","reviewUrl":"https://g.page/r/example/review","contact_phone":"(03) 6234 5678","siteUrl":"https://saigonexpress.com.au"}'::jsonb
)
on conflict (name) do nothing;
