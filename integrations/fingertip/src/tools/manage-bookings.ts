import { SlateTool } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from '../lib/retirement';
import { spec } from '../spec';

let bookingOutputSchema = z.object({
  bookingId: z.string(),
  siteId: z.string().nullable(),
  eventTypeId: z.string().nullable(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  status: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  location: z.string().nullable(),
  attendees: z.any().nullable(),
  cancellationReason: z.string().nullable(),
  rescheduled: z.boolean().nullable(),
  isRecorded: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string()
});

export let listBookings = SlateTool.create(spec, {
  name: 'List Bookings',
  key: 'list_bookings',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { readOnly: true, deprecated: true }
})
  .input(
    z.object({
      siteId: z.string().describe('ID of the site to list bookings for'),
      status: z
        .enum([
          'CANCELLED',
          'ACCEPTED',
          'REJECTED',
          'PENDING',
          'COMPLETED',
          'NO_SHOW',
          'REFUNDED',
          'PENDING_CONFIRMATION'
        ])
        .optional()
        .describe('Filter by booking status'),
      cursor: z.string().optional().describe('Pagination cursor'),
      pageSize: z
        .number()
        .optional()
        .describe('Number of items per page (default: 10, max: 25)')
    })
  )
  .output(
    z.object({
      bookings: z.array(bookingOutputSchema),
      total: z.number(),
      hasNextPage: z.boolean(),
      endCursor: z.string().optional()
    })
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();

export let manageBooking = SlateTool.create(spec, {
  name: 'Manage Booking',
  key: 'manage_booking',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { destructive: true, deprecated: true }
})
  .input(
    z.object({
      bookingId: z.string().describe('ID of the booking'),
      siteId: z.string().describe('ID of the site the booking belongs to'),
      action: z
        .enum(['accept', 'decline', 'complete', 'reschedule', 'cancel'])
        .describe('Action to perform on the booking'),
      cancellationReason: z.string().optional().describe('Reason for cancellation or decline'),
      chargeCancellationFee: z
        .boolean()
        .optional()
        .describe('Whether to charge cancellation fee (for cancel action)'),
      noShow: z.boolean().optional().describe('Mark as no-show (for complete action)'),
      chargeAmountInCents: z
        .number()
        .optional()
        .describe('Amount to charge in cents (for complete action)'),
      newStartTime: z
        .string()
        .optional()
        .describe('New start time in ISO 8601 format (for reschedule action)'),
      newEndTime: z
        .string()
        .optional()
        .describe('New end time in ISO 8601 format (for reschedule action)')
    })
  )
  .output(
    z.object({
      success: z.boolean()
    })
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();
