# Use your own Google OAuth client

The Google Calendar and Gmail plugins sign in with an OAuth client that belongs to you. It's free
and takes a few minutes. Both plugins only read.

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and create a project.
2. **APIs & Services → Library**: enable the **Google Calendar API** and the **Gmail API**.
3. **APIs & Services → OAuth consent screen**: choose **External**, fill in the app name and your
   email, and add your own Google address under **Test users**.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**, application type
   **Desktop app**.
5. Copy the client ID and client secret:
   - in the Caspian app, **Plugins → Google OAuth client**; or
   - set `CASPIAN_GOOGLE_CLIENT_ID` and `CASPIAN_GOOGLE_CLIENT_SECRET`.
6. Turn the plugin on (or `caspian plugins connect gmail`) and sign in.

The app and the `caspian` CLI share the client, saved in `~/.caspian/google-client.json`
(readable by you only). While the consent screen is in **Testing**, Google ends the sign-in after
7 days; reconnect, or publish the consent screen to keep it.
