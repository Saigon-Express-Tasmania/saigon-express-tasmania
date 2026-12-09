// Stands in for npm:@aws-sdk/client-ses. These tests never send email.
class NotAvailable {
  constructor() {
    throw new Error("Amazon SES is not available in these tests");
  }
}

export class SESClient extends NotAvailable {}
export class SendTemplatedEmailCommand extends NotAvailable {}
export class CreateTemplateCommand extends NotAvailable {}
export class UpdateTemplateCommand extends NotAvailable {}
export class DeleteTemplateCommand extends NotAvailable {}
