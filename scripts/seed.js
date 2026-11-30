'use strict';

/**
 * Seeds Firestore (or the local JSON store) with demo data.
 *
 *   npm run seed            # idempotent: only fills what is missing
 *   npm run seed -- --force # overwrite config / guests / gifts / media
 *
 * It is also called automatically at boot when SEED=true in .env.
 */

require('dotenv').config();

const { createStore } = require('../lib/store');

const KID_IDS = ['shivani', 'shivangi', 'shivanshi'];

const CONFIG = {
  partyDate: '2026-01-17T16:00:00+05:30',
  heroTitle: 'Three little stars, one very big day',
  heroSubtitle:
    'Cake, balloons and a whole lot of giggles - we would love for you to be there when Shivani, Shivangi and Shivanshi blow out their candles.',
  venue: {
    name: 'Celebration Garden',
    address: '24 Rose Avenue, Indiranagar, Bengaluru 560038',
    mapQuery: 'Celebration Garden, 24 Rose Avenue, Indiranagar, Bengaluru 560038',
  },
  introVideoUrl: '/assets/videos/intro.mp4',
  introNotes:
    'Please RSVP before 10 January so we can plan the food properly - nothing makes a birthday sadder than wasted cake. Gift ideas are on this page: pick something small for the birthday girl who invited you.',
  dressCode: 'Pastel party wear (comfortable shoes for the lawn)',
  parking: 'Street parking on Rose Avenue. Valet available after 5 PM.',
};

const GUESTS = [
  { phone: '+919999999999', countryCode: '+91', national: '9999999999', name: 'Rahul', invitedBy: 'shivani', seats: 3, veg: 2, nonVeg: 1 },
  { phone: '+918888888888', countryCode: '+91', national: '8888888888', name: 'Priya', invitedBy: 'shivangi', seats: 2, veg: 1, nonVeg: 1 },
  { phone: '+917777777777', countryCode: '+91', national: '7777777777', name: 'Aman', invitedBy: 'shivanshi', seats: 1, veg: 1, nonVeg: 0 },
  { phone: '+916666666666', countryCode: '+91', national: '6666666666', name: 'Neha', invitedBy: 'shivani', seats: 4, veg: 3, nonVeg: 1 },
  { phone: '+915555555555', countryCode: '+91', national: '5555555555', name: 'Karan', invitedBy: 'shivangi', seats: 2, veg: 0, nonVeg: 2 },
  { phone: '+914444444444', countryCode: '+91', national: '4444444444', name: 'Aditi', invitedBy: 'all', seats: 5, veg: 4, nonVeg: 1 },
];

const GIFTS = [
  {
    name: 'Lego Friends Set',
    emoji: '🧱',
    desc: 'Shivani has been circling this one in every toy shop. Any Friends set works.',
    forKids: ['shivani'],
    totalWanted: 2,
  },
  {
    name: 'Unicorn Plush',
    emoji: '🦄',
    desc: 'Big squishy unicorn for the bed. Pastel colours preferred.',
    forKids: ['shivani'],
    totalWanted: 1,
  },
  {
    name: 'Art & Craft Kit',
    emoji: '🎨',
    desc: 'Painting, glitter glue, pom-poms - the messier the better.',
    forKids: ['shivani'],
    totalWanted: 3,
  },
  {
    name: 'Barbie Doll',
    emoji: '👗',
    desc: 'Shivangi is collecting them. Any outfit is a win.',
    forKids: ['shivangi'],
    totalWanted: 2,
  },
  {
    name: '100-piece Puzzle',
    emoji: '🧩',
    desc: 'Animals or princesses, 100 pieces is her sweet spot.',
    forKids: ['shivangi'],
    totalWanted: 2,
  },
  {
    name: 'Board Game',
    emoji: '🎲',
    desc: 'Family board game for 4+ players, ages 5 and up.',
    forKids: ['shivangi'],
    totalWanted: 1,
  },
  {
    name: 'Soft Building Blocks',
    emoji: '🧸',
    desc: 'Chunky soft blocks - she is 3 and everything goes in the mouth.',
    forKids: ['shivanshi'],
    totalWanted: 2,
  },
  {
    name: 'Picture Book Set',
    emoji: '📚',
    desc: 'Board books with bright pictures and very few words.',
    forKids: ['shivanshi'],
    totalWanted: 3,
  },
  {
    name: 'Musical Toy',
    emoji: '🥁',
    desc: 'Drum or xylophone. Yes, the parents have accepted their fate.',
    forKids: ['shivanshi'],
    totalWanted: 1,
  },
  {
    name: 'Outdoor Play Tent',
    emoji: '⛺',
    desc: 'A pop-up tent for the lawn - they can all share this one.',
    forKids: KID_IDS.slice(),
    totalWanted: 1,
  },
  {
    name: 'Watercolour Set',
    emoji: '🖌️',
    desc: 'Washable watercolours with brushes - one per girl would be lovely.',
    forKids: KID_IDS.slice(),
    totalWanted: 3,
  },
];

const MEDIA = [
  { kidId: 'shivani', type: 'photo', url: '/assets/photos/shivani.jpg', caption: 'Shivani, 7', order: 1 },
  { kidId: 'shivani', type: 'video', url: '/assets/videos/shivani.mp4', caption: 'Shivani rehearsing her birthday song', order: 2 },
  { kidId: 'shivangi', type: 'photo', url: '/assets/photos/shivangi.jpg', caption: 'Shivangi, 5', order: 1 },
  { kidId: 'shivangi', type: 'video', url: '/assets/videos/shivangi.mp4', caption: 'Shivangi and her doll tea party', order: 2 },
  { kidId: 'shivanshi', type: 'photo', url: '/assets/photos/shivanshi.jpg', caption: 'Shivanshi, 3', order: 1 },
  { kidId: 'shivanshi', type: 'video', url: '/assets/videos/shivanshi.mp4', caption: 'Shivanshi discovering balloons', order: 2 },
];

const slugify = (value) =>
  String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

async function seed({ store, log = console.log, force = false } = {}) {
  if (!store) throw new Error('seed() requires a store instance');
  const now = new Date().toISOString();

  // 1. Invitation content
  const existingConfig = await store.get('config', 'main');
  if (!existingConfig || force) {
    await store.set('config', 'main', { ...CONFIG, updatedAt: now });
    log('[seed] config/main written');
  } else {
    log('[seed] config/main already exists - left untouched (use --force to overwrite)');
  }

  // 2. Guest list
  let guestsWritten = 0;
  for (const guest of GUESTS) {
    const existing = await store.get('allowedUsers', guest.phone);
    if (existing && !force) continue;
    await store.set('allowedUsers', guest.phone, { ...guest, addedAt: now });
    guestsWritten += 1;
  }
  log(`[seed] guests ensured: ${GUESTS.length} on the list (${guestsWritten} written now)`);

  // 3. Gift wishlist
  const existingGifts = await store.list('gifts');
  if (!existingGifts.length || force) {
    for (const gift of GIFTS) {
      await store.set('gifts', slugify(gift.name), { ...gift, claimed: 0, createdAt: now, updatedAt: now });
    }
    log(`[seed] gifts written: ${GIFTS.length}`);
  } else {
    log(`[seed] gifts already present (${existingGifts.length}) - skipped`);
  }

  // 4. Photos / videos
  const existingMedia = await store.list('media');
  if (!existingMedia.length || force) {
    for (const item of MEDIA) {
      await store.set('media', `${item.kidId}-${item.type}-${item.order}`, { ...item, updatedAt: now });
    }
    log(`[seed] media written: ${MEDIA.length}`);
  } else {
    log(`[seed] media already present (${existingMedia.length}) - skipped`);
  }

  return { guests: GUESTS.length, gifts: GIFTS.length, media: MEDIA.length };
}

module.exports = { seed, CONFIG, GUESTS, GIFTS, MEDIA };

if (require.main === module) {
  (async () => {
    const force = process.argv.includes('--force');
    const store = await createStore({ serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT });
    console.log(`[seed] target: ${store.mode}${store.target ? ` (${store.target})` : ''}`);
    const result = await seed({ store, log: console.log, force });
    console.log(`[seed] done - ${result.guests} guests, ${result.gifts} gifts, ${result.media} media items`);
  })().catch((err) => {
    console.error('[seed] failed:', err);
    process.exit(1);
  });
}

