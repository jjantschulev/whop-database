/** How the database service names itself to Whop: the audience of every identity token it accepts. */
export const AUDIENCE = "https://database.ausjan.com";

/** What a person or a business's API key must hold on an app to use its database: whoever can deploy the app's builds can already run code as the app. */
export const APP_ACCESS = ["developer:manage_builds"];
