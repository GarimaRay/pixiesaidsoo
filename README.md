# Pixiesaidsoo

The shop website for [@pixiesaidsoo](https://instagram.com/pixiesaidsoo): ready-made posters, stickers, and custom posters that customers arrange on a wall or preview in AR.

Live site: https://pixiesaidsoo.higgsfield.app

## Where things are

- `app/src/shop/index.html`: the shop itself
- `app/src/shop/admin.html`: the owner's admin panel, served at `/admin`
- `app/src/shop/api.server.ts`: orders, customer accounts and admin
- `app/src/shop/catalog.ts`: the poster and sticker list
- `app/public/img/`: poster and sticker pictures
- `app/migrations/`: the database tables
- `app/packages/`: libraries that come with the hosting template

## Good to know

- Orders, customer details and uploaded photos live in the site's database and storage, not in this repository.
- The live site is deployed from its host, Higgsfield. Pushing here does not change the live site.
