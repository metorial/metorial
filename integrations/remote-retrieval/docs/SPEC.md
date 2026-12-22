# Remote Retrieval API Specification

## Overview

Remote Retrieval is a logistics service that manages the return and recovery of IT equipment (laptops, monitors, tablets, cell phones) from remote employees. It provides shipping boxes with prepaid labels to employees and tracks the return process end-to-end, serving IT and HR teams during offboarding, equipment upgrades, or transitions.

## Authentication

Remote Retrieval uses **API Key** authentication.

- An API key is obtained from the **Enterprise Remote Retriever portal**.
- The key must be provided in the `Authorization` header as a Bearer token:
  ```
  Authorization: Bearer <API_KEY>
  ```
- You can validate that your API key is active by calling the `GET /api/v1/validate/user` endpoint, which returns the associated email address on success.
- API access is available as part of the Enterprise package.

## Features

### Order Creation

Create equipment return orders by specifying the type of equipment, order type, employee information, and company return address.

- **Equipment types**: Laptop, Monitor, Cell Phone, Tablet.
- **Order types**: "Return To Company" or "Recycle with Data Destruction."
- **Additional services** (optional, for "Return To Company" orders only): Data destruction and return to company, or data destruction and delivery to a new employee.
- Supports creating single or multiple orders in a single request.
- Employee info includes name, email, full address, and phone number.
- Company info includes return contact name, company name, full return address, email, and phone.

### Bulk Order Creation via CSV

Create multiple orders at once by uploading a CSV file. Each row represents a single order with fields for equipment type, order type, employee details, and company information. A CSV template is available for download from the documentation.

The `create_orders_from_csv` tool accepts the complete CSV text and uploads it as the multipart `order_file` field. The `create_return_order` tool accepts structured order details instead.

### Current User

Use `get_current_user` to validate the connected API key and retrieve its associated email address.

### Order Retrieval and Tracking

Retrieve a list of all orders or get details for a specific order. Orders include:

- **Payment status**: Completed or Pending.
- **Order status**: Tracks the full lifecycle — from shipping label creation, to box shipped to employee, to box delivered to employee, to device shipped back to company, to device delivered.
- **Shipment details**: Device type, send status (box to employee), and return status (device to company).

### Company Details

Retrieve the registered company profile information, including company name, email, address, and account creation date.

### Device Pricing

Retrieve real-time pricing for all supported equipment types. Monitor sizes are categorized as standard (17–23 inches) and Monitor_27 (24–27 inches).

## API References

- [Official API documentation](https://www.remoteretrieval.com/api-integration)
- [Official Postman collection](https://www.remoteretrieval.com/api-collection/RR-Enterprise-API-Collection-New.postman_collection.json)

## Events

Enable order events on an Enterprise API-key connection. The [All Orders endpoint](https://www.remoteretrieval.com/api-integration) exposes cursor-paginated snapshots but no public webhook or change feed. The `orders` group checks up to four pages of 25 orders every 15 minutes and resumes at its saved cursor. The first complete sweep establishes a baseline without emitting historical events. Later sweeps emit:

- `order_discovered`: an order ID was newly observed, not necessarily newly created.
- `payment_status_changed`: the observed payment status differs from the prior observation.
- `shipment_status_changed`: the observed order, outbound shipment, or return shipment status differs.

The output includes the current status fields, the previous statuses (or `null`), and the observation time. No employee or company address information is copied into events. For example:

```json
{
  "orderId": 220,
  "deviceType": "Laptop",
  "paymentStatus": "Completed",
  "orderStatus": "Ship to Company: DELIVERED",
  "sendStatus": "DELIVERED",
  "returnStatus": "DELIVERED",
  "previous": {
    "paymentStatus": "Completed",
    "orderStatus": "Ship to Company: TRANSIT",
    "sendStatus": "DELIVERED",
    "returnStatus": "TRANSIT"
  },
  "observedAt": "2026-12-21T12:15:00Z"
}
```

Event IDs identify the order, event type, sweep, and observed revision; a failed check retries from the saved checkpoint. Up to 2,000 orders with the highest IDs are tracked; changes to older orders are not reported. Orders missing for two complete sweeps stop being tracked. Multiple transitions between observations can coalesce, and large accounts can take several intervals to scan. The provider does not supply a transition timestamp. Use a callback environment with durable polling checkpoints. Live polling was not verified.
