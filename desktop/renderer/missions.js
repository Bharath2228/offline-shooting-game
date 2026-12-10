// Campaign mission definitions. A mission is pure data: the level builder,
// objective runner and briefing/debrief screens all read from here, so new
// missions (Phases 5-8) are added by writing a new entry, not new engine code.
//
// Coordinates: the arena spans -52..52 on X and Z. -Z is "north", the
// direction the player faces at yaw 0.

export const MISSIONS = [
  {
    id: "prologue",
    name: "Outpost Kilo",
    subtitle: "Prologue — First Contact",
    sector: "Kargil sector",
    dateText: "May 1999",
    available: true,
    seed: 1999,
    time: "dusk",
    loadout: [true, true, false, false],
    playerStart: { x: 0, z: 44, yaw: 0 },

    // ground climbs ~12 m from the start line to the hostile position, so the
    // last objective is an uphill assault into prepared positions
    terrain: {
      rise: 0.13, riseStart: 44, snowLine: 40,
      features: [
        { x: 4, z: 10, r: 9, h: 1.8 },     // the knoll the OP sits on
        { x: -6, z: -36, r: 15, h: 2.5 },   // the hostile shoulder
        { x: 30, z: -10, r: 12, h: 4 },     // a flanking spur
        { x: -34, z: 14, r: 14, h: 3 },
      ],
      flatten: [
        { x: 4, z: 10, r: 6.5 },
        { x: -6, z: -34, r: 12 },
        { x: 0, z: 44, r: 6 },
      ],
    },

    briefing: [
      "May 1999. Shepherds grazing the high pastures above Kargil report armed men dug in on the ridgelines — heights that are normally left empty through the winter. Patrols sent up to look have come under fire.",
      "Your section is ordered forward to Observation Post Kilo. Get eyes on the ridge, hold the post against whatever comes down it, then clear the position they have built on the north slope.",
    ],
    note: "Outpost Kilo and your section are fictional. The situation they are placed in is not.",

    structures: [
      { kind: "sandbagRing", x: 4, z: 10, r: 3.6, gapAngle: Math.PI / 2 },
      { kind: "bunker", x: -12, z: -34, w: 4.2, d: 2.4, h: 1.5 },
      { kind: "bunker", x: -1, z: -38, w: 3.6, d: 2.2, h: 1.4 },
      { kind: "sandbagLine", x: -6, z: -29, w: 9, rot: 0.08 },
      { kind: "sandbagLine", x: 6, z: -33, w: 5, rot: -0.5 },
    ],

    objectives: [
      {
        type: "reach",
        text: "Move up to Observation Post Kilo",
        x: 4, z: 10, radius: 3.5,
      },
      {
        type: "survive",
        text: "Hold the post — repel the probing attacks",
        spawns: [
          { x: -30, z: -46 }, { x: -10, z: -47 }, { x: 12, z: -47 }, { x: 32, z: -45 },
          { x: -46, z: -22 }, { x: 46, z: -20 },
        ],
        waves: [
          ["rifleman", "rifleman", "rifleman"],
          ["rifleman", "charger", "rifleman", "charger", "marksman"],
        ],
      },
      {
        type: "clear",
        text: "Clear the hostile position on the north slope",
        x: -6, z: -34, radius: 13,
        enemies: [
          { type: "rifleman", x: -12, z: -30 },
          { type: "rifleman", x: -2, z: -33 },
          { type: "rifleman", x: 6, z: -30 },
          { type: "heavy", x: -6, z: -37 },
          { type: "marksman", x: -16, z: -40 },
        ],
        leash: 9,
      },
    ],

    debrief: [
      "What began as reports of a few intruders proved to be a large, prepared occupation of the heights along the Line of Control — in the Dras, Kaksar, Batalik and Mushkoh sub-sectors — overlooking National Highway 1A, the only road supplying Indian forces in Ladakh and Siachen.",
      "India's response, Operation Vijay, would retake those heights one ridge at a time through the summer of 1999. Climbing in the open, against positions sited above them, the infantry's first major objective was the Tololing ridge in the Dras sector.",
    ],
  },
  {
    id: "tololing",
    name: "Tololing",
    subtitle: "The first ridge",
    sector: "Dras sector",
    dateText: "June 1999",
    available: false,
    phase: 5,
  },
  {
    id: "tigerhill",
    name: "Tiger Hill",
    subtitle: "The night assault",
    sector: "Dras sector",
    dateText: "July 1999",
    available: false,
    phase: 6,
  },
  {
    id: "khalubar",
    name: "Khalubar Ridge",
    subtitle: "Batalik sector",
    sector: "Batalik sector",
    dateText: "July 1999",
    available: false,
    phase: 7,
  },
  {
    id: "point4875",
    name: "Point 4875",
    subtitle: "Campaign finale",
    sector: "Mushkoh valley",
    dateText: "July 1999",
    available: false,
    phase: 8,
  },
];
