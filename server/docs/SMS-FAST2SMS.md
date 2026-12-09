# SMS through Fast2SMS

Sign-in and account-deletion codes are sent by the SMS driver chosen with `SMS_DRIVER`:

| Driver     | Use                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------- |
| `console`  | Local development: the message, including the code, is written to the API log. Refused in production. |
| `memory`   | Automated tests only (refused outside `NODE_ENV=test`).                                               |
| `fast2sms` | Real SMS through Fast2SMS's DLT route. The only driver production accepts.                            |

The API creates, hashes, expires, rate-limits and checks every code itself (`src/modules/auth/otp.service.ts`); the
driver only delivers it. Changing the driver changes none of those rules.

## How it sends

`POST https://www.fast2sms.com/dev/bulkV2` with the API key in the `authorization` header and a JSON body:

```json
{
  "route": "dlt",
  "sender_id": "<FAST2SMS_SENDER_ID>",
  "message": 123456,
  "variables_values": "<code>|<minutes>",
  "numbers": "9876543210"
}
```

`message` is the Fast2SMS message ID of the DLT template for the code's purpose and language. Numbers go out as 10
digits without +91; the API only accepts Indian mobile numbers for this driver.

## One-time setup

1. **Fast2SMS account:** complete KYC and make the first wallet payment (Fast2SMS refuses API use before that, codes
   996 and 999).
2. **DLT registration** with an Indian telecom operator's DLT portal: the principal entity, a sender ID (header), and
   one content template per text below, as transactional/service-implicit OTP templates. Register the text exactly,
   with `{#var#}` placeholders: the code always comes first and the minutes second.
3. **Fast2SMS DLT Manager:** add the sender ID and the approved templates; note each template's **message ID**.
4. **API key:** create a dedicated key in Fast2SMS with SMS access only, and, if the API's outbound addresses are
   fixed, restrict it to them ("Allowed IPs").
5. **Server environment** (below), then restart the API. It refuses to start if a required setting is missing.

### Templates to register

| Setting                                 | Text                                                                                                                                                             |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FAST2SMS_TEMPLATE_SIGN_IN_EN`          | Your Gram Panchayat verification code is {#var#}. It expires in {#var#} minutes. Do not share it with anyone.                                                    |
| `FAST2SMS_TEMPLATE_SIGN_IN_GU`          | તમારો ગ્રામ પંચાયત ચકાસણી કોડ {#var#} છે. તે {#var#} મિનિટમાં સમાપ્ત થશે. આ કોડ કોઈને જણાવશો નહીં.                                                                        |
| `FAST2SMS_TEMPLATE_ACCOUNT_DELETION_EN` | Your code to permanently delete your Gram Panchayat account is {#var#}. It expires in {#var#} minutes. If you did not ask for this, do not share it with anyone. |
| `FAST2SMS_TEMPLATE_ACCOUNT_DELETION_GU` | તમારું ગ્રામ પંચાયત ખાતું કાયમ માટે કાઢી નાખવાનો કોડ {#var#} છે. તે {#var#} મિનિટમાં સમાપ્ત થશે. જો તમે આ વિનંતી ન કરી હોય તો આ કોડ કોઈને જણાવશો નહીં.                           |

The texts come from `otpMessage` in `src/infrastructure/sms/sms-sender.ts` (`dltTemplateText` prints them); if that
wording changes, the templates must be registered again. The Gujarati templates are optional: until they are set,
Gujarati requests get the English text of the same purpose.

## Environment variables (server only)

All of these live in the API server's environment or secret store. None may be given to the websites or the mobile
app, and none may use a `NEXT_PUBLIC_` name.

| Variable                                | Required     | Meaning                                                                               |
| --------------------------------------- | ------------ | ------------------------------------------------------------------------------------- |
| `SMS_DRIVER`                            | yes          | `fast2sms`                                                                            |
| `FAST2SMS_API_KEY`                      | yes (secret) | The API key                                                                           |
| `FAST2SMS_SENDER_ID`                    | yes          | DLT sender ID, 3–6 letters                                                            |
| `FAST2SMS_TEMPLATE_SIGN_IN_EN`          | yes          | Message ID of the English sign-in template                                            |
| `FAST2SMS_TEMPLATE_ACCOUNT_DELETION_EN` | yes          | Message ID of the English account-deletion template                                   |
| `FAST2SMS_TEMPLATE_SIGN_IN_GU`          | no           | Message ID of the Gujarati sign-in template                                           |
| `FAST2SMS_TEMPLATE_ACCOUNT_DELETION_GU` | no           | Message ID of the Gujarati account-deletion template                                  |
| `FAST2SMS_TIMEOUT_MS`                   | no (10000)   | How long to wait for Fast2SMS (1000–30000)                                            |
| `FAST2SMS_WEBHOOK_TOKEN`                | no (secret)  | Turns the delivery-report webhook on; ≥ 32 random characters (`openssl rand -hex 32`) |
| `FAST2SMS_BASE_URL`                     | no           | Only for tests; must be https in production                                           |

## Failures

If Fast2SMS refuses the message, cannot be reached or does not answer within `FAST2SMS_TIMEOUT_MS`, the code request
fails with `503 OTP_DELIVERY_FAILED` ("could not be sent; please try again"), the new code is cancelled and the resend
cooldown is lifted, so the person can ask again at once. The hourly per-number and per-IP quotas still count the
attempt. There is no automatic retry: a retry could deliver two codes, and Fast2SMS refuses repeated sends to one
number as spam (code 995). Gateway details never reach the caller.

## Logs and delivery status

Each send writes one log line with `provider`, `purpose`, `language`, `template`, the number's last four digits
(`to`), and either `status: "submitted"` with Fast2SMS's `requestId`, or `failure` (`rejected`, `timeout`,
`unreachable`, `invalid-number`) with the HTTP status and Fast2SMS's `providerCode` and message. The code, the message
text, the full number and the API key are never logged. Watch for `providerCode` 412/413/430–433 (key problems),
416 (wallet empty), 424/425/500 (template or sender ID problems).

"Submitted" means Fast2SMS accepted the message, not that the phone received it. For the final status, configure a
webhook in Fast2SMS:

- URL: `https://<api host>/api/v1/sms/fast2sms/delivery-reports?token=<FAST2SMS_WEBHOOK_TOKEN>`
- method `POST`, content type `application/json`, payload `SIMPLIFIED` / `standard`, event `all`.

Each report is logged as "SMS delivered" (info) or "SMS not delivered" (warn) with `requestId`, `status`,
`description`, `failureReason`, `attempt` and the last four digits, so it can be matched to the send. A missing or
wrong token gets 404, as does any request while `FAST2SMS_WEBHOOK_TOKEN` is unset. The token is Fast2SMS's only way to
authenticate the webhook: keep it secret, rotate it if it leaks, and make sure the load balancer does not log query
strings (this API strips them from its own logs).

## Local development and tests

Keep `SMS_DRIVER=console` for local development: codes appear in the API log and no SMS is sent or paid for. To try
the real gateway from a development machine, set the variables above in your own `server/.env` (never commit it);
real messages will be sent and charged.

Tests never call Fast2SMS: `src/infrastructure/sms/*.spec.ts` use mocked responses, and `test/fast2sms.e2e-spec.ts`
runs the whole sign-in flow against a local mock of the Fast2SMS API.

## Not yet verified against the real Fast2SMS service

- That the DLT route accepts `message` as a number (Fast2SMS's schema types it as an integer).
- How Gujarati (Unicode) templates are sent on the DLT route: Fast2SMS's documentation does not describe a language
  parameter for it. Test one Gujarati template before setting the `_GU` variables.
- The exact webhook payload Fast2SMS sends for this account's settings.
