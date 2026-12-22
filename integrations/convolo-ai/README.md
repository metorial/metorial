# <img src="logo.svg" height="20"> Convolo Ai

Trigger phone calls to leads and connect them with available sales agents using Speed To Lead™. Retrieve call reports and statistics for both inbound (Speed To Lead) and outbound (Power Dialer) sales campaigns. Filter call data by date range, status, agents, teams, and projects. Discover dialer agent IDs and contact details, and count matching calls without fetching call records. Dynamically assign agents to calls and pass lead details such as phone number, name, and email. Access aggregated call metrics including total calls, answered calls, missed calls, talk times, and AI talk time breakdowns.

## Events

Add a Brightcall account API key with Speed To Lead Calls and Leads read
permission to enable `speed_to_lead_call_completed` and
`speed_to_lead_lead_created` for the connected widget. Widget read permission
also enables server-side filtering when the widget is found. Use the optional
Power Dialer API key for `dialer_call_reported`. Both groups check Brightcall
reports every 15 minutes and resume longer reports on the next check.
See the [Speed To Lead reports](https://help.brightcall.ai/en/articles/8613115-getting-calls-reports-via-api)
and [Power Dialer reports](https://help.brightcall.ai/en/articles/9867171-getting-dialer-calls-reports-via-api).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
