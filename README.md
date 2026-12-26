# Long Way

Navigation for people who would rather take the fun roads. Pick a destination and how much extra time
you can spare, or ask for a loop, and it finds the best driving that fits. Then it talks you through it.

Everything runs on the phone. There is no server, no account and no AI at run time.

## Putting it online

1. Upload everything in this folder to a **public** GitHub repository, keeping the folders as they are.
   The `.github` folder has to come along; it holds the build instructions.
2. In the repository: **Settings > Pages > Build and deployment > Source: GitHub Actions**.
3. Open the **Actions** tab, choose **Build Long Way**, then **Run workflow**.
4. When it finishes, open `https://YOURNAME.github.io/REPOSITORY/` in Chrome on your phone, tap the
   three dots and choose **Install app** (or **Add to home screen**).

The first build downloads all of Texas and scores every road. After that, changing the app takes a couple of
minutes, and the roads refresh by themselves once a month.

## How a road is scored

| Ingredient | Where it comes from |
|---|---|
| Curves | Road shape from OpenStreetMap, weighed by the speed limit. A 60 mph sweeper beats a 25 mph cul-de-sac, and a straight road scores near zero however fast it is |
| Hills | Steepness from AWS Terrain Tiles |
| Low traffic | TxDOT's daily traffic count for that stretch, or a typical figure for the road type |
| Scenery | Woods, parks and water beside the road, and no buildings |
| Marked down for | Traffic signals, city streets, freeways, ramps, gravel |

The formula is `fun_score` in `build/build_data.py` and `LW.fun` in `app/router.js`. Keep the two the same.

## In the car

Android Auto only shows navigation apps installed through the Play Store, so the **Car** button writes the trip as a
route file for [OsmAnd](https://osmand.net), which is free and works there. `app/gpx.js` has the format.

## What's in here

- `app/` the phone app. `router.js` plans trips, `nav.js` does turn-by-turn, `app.js` is the screen.
- `build/` turns raw map data into scored roads and map tiles.
- `test/` checks. `node test/test.js <data folder>` drives simulated trips with noisy GPS and wrong turns.

## Credits

Roads © OpenStreetMap contributors (ODbL). Traffic counts, limits and surface from the TxDOT Roadway
Inventory. Terrain from AWS Terrain Tiles. Map drawing by MapLibre GL JS. Lettering is Overpass and Noto Sans.
