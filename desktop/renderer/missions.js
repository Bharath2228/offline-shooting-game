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
    // late-season flurries at altitude, blown down the valley from the north-west
    weather: { snow: 0.22, drift: 0.3, wind: [1.6, 1.9] },
    loadout: [true, true, false, false],
    squad: 3,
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

    // Things left behind. Gear ids are models in models/props; a "letter" can
    // be picked up and read with F. All people in them are fictional.
    stories: [
      {
        // the patrol that went up before you: they got this far
        x: 19, z: 2, rot: 0.6,
        items: [
          { id: "vintage_radio_transceiver", dx: 0, dz: 0, rot: 0.3 },
          { id: "metal_jerrycan_green", dx: 0.9, dz: 0.4, rot: -0.4 },
          { id: "ammo_box", dx: -0.7, dz: 0.5, rot: 1.2 },
          { id: "pot_enamel_01", dx: 0.4, dz: -0.8, rot: 0, tilt: 1.4 },
          { id: "Lantern_01", dx: -0.5, dz: -0.6, rot: 0.8 },
        ],
        letter: {
          dx: 0.15, dz: 0.85,
          title: "An unsent letter",
          caption: "Folded into a field dressing pouch beside a dead radio set.",
          body: [
            "Respected Maa,",
            "We are sent up for a few days to look at the ridge. Nothing to worry. The snow has gone early this year and the grass is already coming up on the slopes, the shepherds say they have never seen it so early.",
            "The radio battery is weak in the cold so I am writing instead. Tell Chhotu I have kept the stone he asked for, a white one from the river.",
            "Last night we saw lights on the top where nobody should be. Havildar sahib says it is shepherds also. I think so too.",
            "Your son,",
            "Bishan",
          ],
        },
      },
      {
        // inside the hostile position: these positions were not built in a night
        x: -9, z: -38.6, rot: -0.2,
        items: [
          { id: "wooden_military_crate", dx: 0, dz: 0, rot: 0 },
          { id: "wooden_military_crate", dx: 1.15, dz: 0.1, rot: 0.08 },
          { id: "ammo_box", dx: 0.5, dz: 0.9, rot: 0.5 },
          { id: "can_rusted", dx: -0.8, dz: 0.6, rot: 0 },
          { id: "can_rusted", dx: -1.0, dz: 0.9, rot: 1, tilt: 1.57 },
          { id: "can_rusted", dx: -0.6, dz: 1.1, rot: 2 },
        ],
        letter: {
          dx: 0.6, dz: 0.45, kind: "slate",
          title: "Marks on a crate lid",
          caption: "Scratched into the wood with a bayonet point.",
          body: [
            "Rows of tally marks in groups of five — one for each day. Forty-one of them.",
            "Below, a ration count: flour, sugar, tea, kerosene, each crossed out and re-written lower, again and again.",
            "Whoever kept it had been up here since the snow was deep, waiting for the passes to open behind them.",
          ],
        },
      },
    ],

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
    available: true,
    phase: 5,
    seed: 613,
    time: "day",
    // the light moves through the afternoon as the section climbs (one entry per objective)
    light: ["day", "day", "afternoon", "afternoon", "dusk"],
    weather: { snow: 0, drift: 0.25, wind: [1.2, -0.6] },
    loadout: [true, true, false, false],
    squad: 3,
    playerStart: { x: 2, z: 46, yaw: 0 },

    // A steep spine climbed from the south. Gullies fall away on both sides,
    // so the only way up is along the crest, past one position after another.
    terrain: {
      rise: 0.3, riseStart: 48, snowLine: 26,
      features: [
        { x: 0, z: 30, r: 13, h: 2 },
        { x: 4, z: 8, r: 11, h: 3.5 },      // first sangar knoll
        { x: -2, z: -16, r: 14, h: 3 },     // the shoulder
        { x: 0, z: -40, r: 12, h: 5 },      // Tololing Top
        { x: -26, z: 10, r: 15, h: -5 },    // western gully
        { x: 27, z: -6, r: 15, h: -5.5 },   // eastern gully
        { x: -24, z: -30, r: 13, h: -3 },
        { x: 24, z: 30, r: 12, h: -3 },
      ],
      flatten: [
        { x: 2, z: 46, r: 6 },
        { x: -3, z: 24, r: 5 },
        { x: 5, z: 7, r: 6 },
        { x: -1, z: -17, r: 9 },
        { x: 0, z: -39, r: 9 },
      ],
    },

    briefing: [
      "June 1999, Dras. Tololing rises straight off National Highway 1A, and from its crest the enemy has been directing artillery onto the one road that supplies every post from here to Siachen. Attack after attack up its bare slopes has been beaten back since the end of May.",
      "Now the battalion goes again, with every gun in the sector behind it. Your section leads the climb up the spine: take the first sangar, hold it, clear the bunkers on the shoulder, and get onto the top before the light goes.",
    ],
    note: "Your section and its positions are fictional; the battle they are set in is not. The real assault on Tololing was made at night — this mission compresses it into one long afternoon.",

    stories: [
      {
        // left by someone in one of the earlier attempts
        x: -6, z: 20, rot: 0.4,
        items: [
          { id: "ammo_box", dx: 0, dz: 0, rot: 0.2 },
          { id: "metal_jerrycan_green", dx: 0.8, dz: -0.2, rot: 1.1, tilt: 1.5 },
          { id: "can_rusted", dx: -0.5, dz: 0.4, rot: 0 },
        ],
        letter: {
          dx: 0.3, dz: 0.7,
          title: "A page from a field notebook",
          caption: "Torn out and weighted down under a flat stone.",
          body: [
            "Second time up this gully. Last night we got as far as the big rock before they found us with the machine gun. Their fire comes from above and both sides, and there is nothing to get behind except each other.",
            "Water is short. The cold at night is worse than the firing.",
            "If someone finds this — we were here. We got this far.",
            "— Gopal",
          ],
        },
      },
      {
        x: 3.5, z: -43.5, rot: 0.1,
        items: [
          { id: "wooden_military_crate", dx: 0, dz: 0, rot: 0 },
          { id: "ammo_box", dx: 1.0, dz: 0.3, rot: 0.6 },
          { id: "ammo_box", dx: 1.1, dz: -0.3, rot: 0.1 },
        ],
        letter: {
          dx: -0.6, dz: 0.6, kind: "slate",
          title: "A range card",
          caption: "Pinned under a stone beside the machine-gun pit.",
          body: [
            "A sketch of the slope below, drawn with care: every bend in the gully, the big rock, the knoll with the sangar — each with a range written beside it in metres.",
            "Fire for every approach had been worked out long before anyone came up it.",
          ],
        },
      },
    ],

    structures: [
      { kind: "bunker", x: 5, z: 6, w: 4, d: 2.4, h: 1.5 },
      { kind: "sandbagLine", x: 0, z: 9, w: 4, rot: 0.3 },
      { kind: "bunker", x: -8, z: -15, w: 4, d: 2.4, h: 1.5 },
      { kind: "bunker", x: 7, z: -19, w: 3.6, d: 2.2, h: 1.4 },
      { kind: "sandbagLine", x: -1, z: -12, w: 6, rot: -0.1 },
      { kind: "bunker", x: -5, z: -38, w: 4.4, d: 2.6, h: 1.6 },
      { kind: "bunker", x: 5, z: -41, w: 4, d: 2.4, h: 1.6 },
      { kind: "sandbagLine", x: 0, z: -34, w: 7, rot: 0.05 },
    ],

    objectives: [
      {
        type: "reach",
        text: "Climb the gully to the start line",
        x: -3, z: 24, radius: 4,
      },
      {
        type: "clear",
        text: "Take the first sangar",
        x: 4, z: 6, radius: 11,
        enemies: [
          { type: "rifleman", x: 3, z: 4 },
          { type: "rifleman", x: 7, z: 4.5 },
          { type: "rifleman", x: -2, z: 6 },
          { type: "marksman", x: 2, z: -8 },
        ],
        leash: 6,
      },
      {
        type: "survive",
        text: "Hold the sangar — they will counter-attack down the ridge",
        spawns: [
          { x: -8, z: -24 }, { x: 8, z: -26 }, { x: 0, z: -30 }, { x: -18, z: -12 }, { x: 18, z: -14 },
        ],
        waves: [
          ["rifleman", "rifleman", "charger", "rifleman"],
          ["rifleman", "charger", "charger", "rifleman", "marksman"],
        ],
      },
      {
        type: "clear",
        text: "Clear the bunkers on the shoulder",
        x: 0, z: -16, radius: 13,
        enemies: [
          { type: "rifleman", x: -8, z: -17 },
          { type: "rifleman", x: -5, z: -14 },
          { type: "heavy", x: 7, z: -20.5 },
          { type: "rifleman", x: 3, z: -13 },
          { type: "marksman", x: 0, z: -30 },
        ],
        leash: 7,
      },
      {
        type: "clear",
        text: "Take Tololing Top",
        x: 0, z: -39, radius: 12,
        enemies: [
          { type: "heavy", x: -5, z: -39.5 },
          { type: "heavy", x: 5, z: -42.5 },
          { type: "rifleman", x: -2, z: -35.5 },
          { type: "rifleman", x: 3, z: -35.5 },
          { type: "rifleman", x: -9, z: -42 },
          { type: "marksman", x: 9, z: -46 },
          { type: "charger", x: 0, z: -44 },
        ],
        leash: 6,
      },
    ],

    debrief: [
      "Tololing overlooks National Highway 1A near Dras. From the end of May 1999, units led by 18 Grenadiers attacked up its slopes again and again against positions sited above them, and paid heavily for every metre. Major Rajesh Singh Adhikari was killed leading one of those attacks on 30 May; he was awarded the Maha Vir Chakra posthumously.",
      "On the night of 12–13 June, 2 Rajputana Rifles attacked behind one of the heaviest artillery fire plans of the war and took Tololing Top. Major Vivek Gupta, commanding the leading company, was killed in the assault and was also awarded the Maha Vir Chakra posthumously.",
      "Tololing was the first major height retaken in the conflict. It turned the momentum of Operation Vijay, and the ridges beyond it — including Tiger Hill — followed over the next weeks.",
    ],
  },
  {
    id: "tigerhill",
    name: "Tiger Hill",
    subtitle: "The night assault",
    sector: "Dras sector",
    dateText: "July 1999",
    available: true,
    phase: 6,
    seed: 4660,
    time: "assault",
    night: true,           // enemy and section fire is badly aimed until a flare is up
    // moonless climb; first light comes up over the ridges for the final assault
    light: ["assault", "assault", "assault", "assault", "dawn"],
    weather: { snow: 0.12, drift: 0.35, wind: [2.2, 1.1] },
    // the defenders put up flares over whatever you are attacking
    flares: { from: "objective", interval: [13, 21], first: 30 },
    loadout: [true, true, false, false],
    squad: 3,
    support: { artillery: 2, air: 1, airFrom: 4 },
    playerStart: { x: -3, z: 47, yaw: 0 },

    // Longer and steeper than Tololing: a broken spur, then a near-vertical
    // face, then the summit ridge. The far side drops away into nothing.
    terrain: {
      rise: 0.42, riseStart: 50, snowLine: 18,
      features: [
        { x: -4, z: 30, r: 10, h: 2.5 },
        { x: 6, z: 18, r: 9, h: -2.5 },     // a fold the spur bends around
        { x: -6, z: 4, r: 12, h: 4.5 },     // the spur bunkers
        { x: 2, z: -12, r: 9, h: 6 },       // the face
        { x: 0, z: -38, r: 15, h: 7 },      // the summit
        { x: -28, z: -4, r: 16, h: -7 },
        { x: 28, z: -16, r: 16, h: -7 },
        { x: 26, z: 30, r: 12, h: -4 },
        { x: -26, z: 34, r: 12, h: -3 },
      ],
      flatten: [
        { x: -3, z: 47, r: 6 },
        { x: -2, z: 22, r: 5 },
        { x: -6, z: 3, r: 8 },
        { x: 1, z: -22, r: 6 },
        { x: 0, z: -38, r: 10 },
      ],
    },

    briefing: [
      "July 1999, Dras. Tiger Hill is the highest point on the ridge line, and the last of the big heights overlooking the highway. Its faces are steep enough that it can only be climbed at night, and by men roped together.",
      "The guns will hit the top before you move. Your section climbs the spur in the dark, clears the bunkers on it, gets up the face and holds there until first light — then goes for the summit. Fire support is yours to call (C) onto anything you can see. When the light comes up, so do the aircraft.",
    ],
    note: "Your section and its route are fictional, and the climb is shortened to fit; the battle it is set in is not.",

    stories: [
      {
        // a rope and kit left by an earlier patrol where the face starts
        x: 4, z: -4, rot: -0.3,
        items: [
          { id: "ammo_box", dx: 0, dz: 0, rot: 0.4 },
          { id: "metal_jerrycan_green", dx: -0.7, dz: 0.3, rot: 0.2 },
          { id: "vintage_radio_transceiver", dx: 0.6, dz: 0.5, rot: -0.8 },
        ],
        letter: {
          dx: -0.1, dz: 0.8,
          title: "A message pad",
          caption: "Carbon copy of a radio log, the last entries in pencil.",
          body: [
            "0215 — Reached the rock. Rope fixed. Moving up.",
            "0240 — Fire from the left, no casualties. Holding.",
            "0310 — Two up the face. Others to follow on the rope.",
            "0315 — If you are reading this, come up after us. It can be done.",
          ],
        },
      },
      {
        x: -6, z: -41, rot: 0.5,
        items: [
          { id: "wooden_military_crate", dx: 0, dz: 0, rot: 0.1 },
          { id: "Lantern_01", dx: 0.7, dz: 0.2, rot: 0 },
          { id: "pot_enamel_01", dx: -0.6, dz: 0.5, rot: 0.6, tilt: 1.5 },
        ],
        letter: {
          dx: 0.2, dz: 0.8, kind: "slate",
          title: "A ration tally",
          caption: "Scratched into the lid of a crate.",
          body: [
            "Rows of short strokes, one for each day, and beside them a second column for the water that came up the hill. The second column stops long before the first.",
          ],
        },
      },
    ],

    structures: [
      { kind: "sandbagLine", x: -2, z: 22, w: 3.5, rot: 0.2 },
      { kind: "bunker", x: -8, z: 2, w: 4, d: 2.4, h: 1.5 },
      { kind: "bunker", x: -1, z: 5, w: 3.6, d: 2.2, h: 1.4 },
      { kind: "sandbagLine", x: -5, z: 8, w: 6, rot: -0.15 },
      { kind: "sandbagLine", x: 1, z: -20, w: 5, rot: 0.1 },
      { kind: "bunker", x: -6, z: -36, w: 4.4, d: 2.6, h: 1.6 },
      { kind: "bunker", x: 6, z: -38, w: 4, d: 2.4, h: 1.6 },
      { kind: "bunker", x: 0, z: -45, w: 4, d: 2.4, h: 1.6 },
      { kind: "sandbagLine", x: 0, z: -31, w: 8, rot: 0 },
    ],

    objectives: [
      {
        type: "wait",
        text: "The guns are firing on the summit — wait for the barrage to lift",
        waitText: "Barrage lifts in",
        duration: 18,
        barrage: { x: 0, z: -40, r: 16, rate: 0.8 },
      },
      {
        type: "reach",
        text: "Climb the spur in the dark",
        x: -2, z: 20, radius: 4,
      },
      {
        type: "clear",
        text: "Clear the bunkers on the spur",
        x: -5, z: 4, radius: 12,
        enemies: [
          { type: "rifleman", x: -8, z: 0.5 },
          { type: "rifleman", x: -1, z: 3.5 },
          { type: "heavy", x: -5, z: 6.5 },
          { type: "rifleman", x: 3, z: 1 },
          { type: "marksman", x: 0, z: -14 },
        ],
        leash: 6,
      },
      {
        type: "survive",
        text: "Get up the face and hold until first light",
        spawns: [
          { x: -10, z: -34 }, { x: 10, z: -34 }, { x: 0, z: -44 }, { x: -18, z: -24 }, { x: 16, z: -26 },
        ],
        waves: [
          ["rifleman", "rifleman", "charger", "rifleman"],
          ["rifleman", "charger", "rifleman", "charger", "rifleman"],
          ["rifleman", "heavy", "charger", "rifleman", "marksman"],
        ],
      },
      {
        type: "clear",
        text: "First light — take the summit of Tiger Hill",
        x: 0, z: -39, radius: 13,
        enemies: [
          { type: "heavy", x: -6, z: -37.5 },
          { type: "heavy", x: 6, z: -39.5 },
          { type: "heavy", x: 0, z: -46.5 },
          { type: "rifleman", x: -3, z: -33 },
          { type: "rifleman", x: 3, z: -33 },
          { type: "rifleman", x: -10, z: -43 },
          { type: "marksman", x: 10, z: -46 },
          { type: "charger", x: 2, z: -42 },
        ],
        leash: 6,
      },
    ],

    debrief: [
      "Tiger Hill dominates the Dras sector and the highway below it. After Tololing fell, the defences on it were pounded for days by artillery, and the Indian Air Force, flying under Operation Safed Sagar, struck the positions on the heights.",
      "On the night of 3–4 July 1999, 18 Grenadiers climbed for the summit while 8 Sikh secured the approaches on the western side. The leading team of the Ghatak commando platoon went up a near-vertical face to reach the bunkers above.",
      "Grenadier Yogendra Singh Yadav, nineteen years old, was part of that leading team. Hit many times, he kept fighting and cleared positions on the way up. He was awarded the Param Vir Chakra, India's highest wartime gallantry award — the youngest ever to receive it — and he survived.",
      "The capture of Tiger Hill was announced on 4 July. Fighting on its slopes went on for some days after, but the last great height in Dras was back in Indian hands.",
    ],
  },
  {
    id: "khalubar",
    name: "Khalubar Ridge",
    subtitle: "Batalik sector",
    sector: "Batalik sector",
    dateText: "July 1999",
    available: true,
    phase: 7,
    seed: 7311,
    time: "assault",
    night: true,
    // two spurs climbed in the dark; first light on the counter-attack, full day on the ridge
    light: ["assault", "assault", "dawn", "day", "day"],
    weather: { snow: 0.05, drift: 0.3, wind: [-1.6, 1.2] },
    flares: { from: "objective", interval: [12, 19], first: 10, until: 2 },
    loadout: [true, true, false, false],
    squad: 3,
    support: { artillery: 1 },
    playerStart: { x: -12, z: 47, yaw: 0.25 },

    // Wide, open ground: two spurs run north to the Khalubar ridgeline with a
    // deep nala between them. You take the west spur; Bravo takes the east.
    terrain: {
      rise: 0.2, riseStart: 50, snowLine: 22,
      features: [
        { x: -20, z: 30, r: 11, h: 2.5 },   // west spur
        { x: -20, z: 8, r: 12, h: 3.5 },
        { x: -17, z: -14, r: 11, h: 3.5 },
        { x: 20, z: 30, r: 11, h: 2.5 },    // east spur
        { x: 20, z: 8, r: 12, h: 3.5 },
        { x: 17, z: -14, r: 11, h: 3.5 },
        { x: 0, z: 24, r: 13, h: -4 },      // the nala between them
        { x: 0, z: 2, r: 14, h: -5 },
        { x: 0, z: -18, r: 10, h: -2.5 },
        { x: -13, z: -36, r: 12, h: 5 },    // Khalubar ridgeline
        { x: 0, z: -38, r: 12, h: 6 },
        { x: 13, z: -36, r: 12, h: 5 },
        { x: -42, z: 0, r: 16, h: -4 },
        { x: 42, z: 0, r: 16, h: -4 },
      ],
      flatten: [
        { x: -12, z: 47, r: 6 },
        { x: -20, z: 24, r: 5 },
        { x: -19, z: 5, r: 7 },
        { x: 19, z: 5, r: 7 },
        { x: -12, z: -34, r: 6 },
        { x: 0, z: -37, r: 7 },
        { x: 12, z: -34, r: 6 },
      ],
    },

    briefing: [
      "July 1999, Batalik. Khalubar Ridge looks down on every approach in this sector, and the enemy has strung bunkers along it, each covering the next. A straight climb up the middle would be walking into all of them at once.",
      "So the section splits. You lead Alpha up the west spur with Kilo-2; Bravo — Kilo-3 and Kilo-4 — goes up the east spur. Each clears its own spur in the dark, you both hold through the counter-attack at first light, then close on the bunker chain from either end and meet on the ridge. One fire mission is available (C). Regroup (T, down) brings Bravo back to you at any time.",
    ],
    note: "Your section and its route are fictional; the battle it is set in is not. Khalubar was taken by night attacks — the mission carries the fight on into the morning.",

    stories: [
      {
        x: -24, z: 20, rot: 0.6,
        items: [
          { id: "ammo_box", dx: 0, dz: 0, rot: 0.3 },
          { id: "pot_enamel_01", dx: 0.7, dz: 0.3, rot: 0 },
          { id: "can_rusted", dx: -0.6, dz: 0.2, rot: 0.9, tilt: 1.5 },
        ],
        letter: {
          dx: 0.1, dz: 0.8,
          title: "A letter, never posted",
          caption: "Folded small, in a breast pocket's shape.",
          body: [
            "Ama — the hills here are bigger than ours at home, and there are no trees on them at all. At night the stars are so close you could knock them down with a stick.",
            "Tell Kanchha to mind his studies. When I come back in the winter I will bring him a proper watch.",
            "Do not worry. We are all together here, and the officers are good men.",
            "— Prem",
          ],
        },
      },
      {
        x: 4, z: -42, rot: -0.2,
        items: [
          { id: "wooden_military_crate", dx: 0, dz: 0, rot: 0.1 },
          { id: "vintage_radio_transceiver", dx: 0.8, dz: 0.2, rot: -0.5 },
          { id: "metal_jerrycan_green", dx: -0.7, dz: 0.3, rot: 0.4 },
        ],
        letter: {
          dx: 0.2, dz: 0.8, kind: "slate",
          title: "A fire plan",
          caption: "Chalked on the inside of a bunker's door.",
          body: [
            "Each bunker on the ridge is drawn as a small box, and from each a pair of lines fans out across the slopes below — onto the spurs, and onto the approaches to the next bunker along.",
            "Nothing on either spur was out of reach of two of them at once.",
          ],
        },
      },
    ],

    structures: [
      { kind: "sandbagLine", x: -20, z: 22, w: 3.5, rot: 0.1 },
      { kind: "bunker", x: -21, z: 3, w: 4, d: 2.4, h: 1.4 },
      { kind: "sandbagLine", x: -16, z: 6, w: 5, rot: -0.3 },
      { kind: "bunker", x: 21, z: 3, w: 4, d: 2.4, h: 1.4 },
      { kind: "sandbagLine", x: 16, z: 6, w: 5, rot: 0.3 },
      { kind: "bunker", x: -16, z: -36, w: 4, d: 2.4, h: 1.5 },
      { kind: "bunker", x: -6, z: -38.5, w: 4, d: 2.4, h: 1.5 },
      { kind: "bunker", x: 6, z: -38.5, w: 4, d: 2.4, h: 1.5 },
      { kind: "bunker", x: 16, z: -36, w: 4, d: 2.4, h: 1.5 },
      { kind: "sandbagLine", x: -11, z: -31, w: 6, rot: 0.15 },
      { kind: "sandbagLine", x: 11, z: -31, w: 6, rot: -0.15 },
    ],

    objectives: [
      {
        type: "reach",
        text: "Climb to the foot of the west spur",
        x: -20, z: 25, radius: 4,
        element: { mates: [1, 2], x: 19, z: 25, go: "Bravo moving. East spur.", arrive: "Bravo at the foot of the east spur." },
      },
      {
        type: "clear",
        text: "Clear both spur outposts — Bravo is on the east one",
        x: -19, z: 4, radius: 10,
        enemies: [
          { type: "rifleman", x: -21, z: 1 },
          { type: "rifleman", x: -16, z: 3.5 },
          { type: "marksman", x: -24, z: -6 },
          { type: "rifleman", x: 21, z: 1 },
          { type: "rifleman", x: 17, z: 3 },
        ],
        leash: 6,
        element: { mates: [1, 2], x: 18, z: 9, go: "Bravo going up. Watch your left, we'll watch ours.", arrive: "Bravo on the east outpost." },
      },
      {
        type: "survive",
        text: "First light — hold both spurs against the counter-attack",
        spawns: [
          { x: -14, z: -28 }, { x: 14, z: -28 }, { x: 0, z: -24 }, { x: -30, z: -20 }, { x: 30, z: -20 },
        ],
        waves: [
          ["rifleman", "rifleman", "charger", "rifleman", "charger"],
          ["rifleman", "heavy", "charger", "rifleman", "marksman", "charger"],
        ],
        element: { mates: [1, 2], x: 19, z: 3, go: "Bravo digging in on the east spur.", arrive: "Bravo set. We have the east side." },
      },
      {
        type: "clear",
        text: "Clear the bunker chain on Khalubar Ridge",
        x: 0, z: -37, radius: 20,
        enemies: [
          { type: "rifleman", x: -16, z: -38.5 },
          { type: "heavy", x: -6, z: -41 },
          { type: "rifleman", x: -10, z: -33.5 },
          { type: "heavy", x: 6, z: -41 },
          { type: "rifleman", x: 10, z: -33.5 },
          { type: "rifleman", x: 16, z: -38.5 },
          { type: "marksman", x: 0, z: -46 },
          { type: "charger", x: -2, z: -36 },
        ],
        leash: 6,
        element: { mates: [1, 2], x: 15, z: -27, go: "Bravo moving on the eastern bunkers. Don't shoot us coming the other way!", arrive: "Bravo on the ridge, east end." },
      },
      {
        type: "reach",
        text: "Link up with Bravo on the ridge",
        x: 0, z: -35, radius: 5,
        element: { mates: [1, 2], x: 3, z: -34, go: "Bravo coming to you along the top.", arrive: "Bravo here. Ridge is ours." },
      },
    ],

    debrief: [
      "Khalubar Ridge dominates the Batalik sector. In early July 1999, 1/11 Gorkha Rifles, commanded by Colonel Lalit Rai, attacked along its ridgeline against a chain of positions sited to cover one another.",
      "On the night of 2–3 July, Lieutenant Manoj Kumar Pandey led his platoon against those bunkers. Wounded more than once, he kept going and cleared positions in turn, and was killed at the last of them. He was awarded the Param Vir Chakra posthumously.",
      "The ground his platoon took gave the battalion a firm base, and Khalubar was secured within days. It was one of the last major heights in Batalik to be retaken, and the fighting in the sector turned decisively after it.",
    ],
  },
  {
    id: "point4875",
    name: "Point 4875",
    subtitle: "Campaign finale",
    sector: "Mushkoh valley",
    dateText: "July 1999",
    available: true,
    phase: 8,
    seed: 4875,
    time: "assault",
    night: true,
    // the climb in the dark, the duel at first light, the summit in full day
    light: ["assault", "assault", "dawn", "day", "day", "day"],
    weather: { snow: 0.2, drift: 0.45, wind: [2.6, -0.8] },
    flares: { from: "objective", interval: [12, 18], first: 12, until: 2 },
    loadout: [true, true, false, false],
    squad: 2,
    support: { artillery: 1 },
    // nothing is dropped and nothing is brought up: what you carry and two caches
    scarce: { reserve: 0.4, grenades: 1 },
    playerStart: { x: 6, z: 48, yaw: 0.05 },

    // The longest and steepest climb in the campaign: lower slopes, a shoulder
    // with an outpost, a flat top, then the summit. A crag stands off to the west
    // across a gully — a sniper's ground.
    terrain: {
      rise: 0.55, riseStart: 52, snowLine: 10,
      features: [
        { x: 4, z: 30, r: 10, h: 2 },
        { x: 6, z: 5, r: 12, h: 3.5 },      // the shoulder
        { x: -2, z: -16, r: 11, h: 4 },     // Flat Top
        { x: 2, z: -40, r: 14, h: 9 },      // the summit
        { x: -14, z: -2, r: 12, h: -5 },    // gully below the crag
        { x: -32, z: -20, r: 13, h: 8 },    // the western crag
        { x: -36, z: -6, r: 8, h: 5 },
        { x: -24, z: -33, r: 9, h: 6 },
        { x: 26, z: 10, r: 14, h: -7 },
        { x: 24, z: -24, r: 14, h: -8 },
        { x: -20, z: 34, r: 12, h: -4 },
      ],
      flatten: [
        { x: 6, z: 48, r: 6 },
        { x: 4, z: 24, r: 5 },
        { x: 6, z: 5, r: 8 },
        { x: -2, z: -16, r: 9 },
        { x: 2, z: -39, r: 10 },
        { x: -30, z: -20, r: 3 },
        { x: -36, z: -8, r: 3 },
        { x: -24, z: -32, r: 3 },
      ],
    },

    briefing: [
      "July 1999, the Mushkoh valley. Point 4875 is the last height the enemy holds over this valley, and the longest climb of the campaign — steeper than Tiger Hill, and the air thinner the higher you go.",
      "The section is down to three: you, Kilo-2 and Kilo-3. Nothing is being carried up behind you. Your ammunition is what you take with you, plus whatever the column ahead left on the hill — make every round count. One fire mission is available (C).",
      "Climb to the shoulder in the dark and take the outpost on it. At first light a sniper on the western crag will have the slope covered: find him, then get onto Flat Top, hold it, and take the summit.",
    ],
    note: "Your section and its route are fictional; the battle it is set in is not. The mission ends with a tribute to a soldier who fought here; he is not portrayed in the game.",

    caches: [
      {
        x: 1, z: 13, rot: 0.3, ammo: 0.5, grenades: 1,
        prompt: "Take the ammunition left here",
        toast: "AMMUNITION — LEFT BY THE COLUMN AHEAD",
        items: [
          { id: "ammo_box", dx: 0, dz: 0, rot: 0.2 },
          { id: "ammo_box", dx: 0.55, dz: 0.15, rot: -0.3 },
          { id: "metal_jerrycan_green", dx: -0.7, dz: 0.2, rot: 0.6 },
        ],
      },
      {
        x: 3, z: -12, rot: -0.4, ammo: 0.6, grenades: 1, health: 40,
        prompt: "Take the last ammunition and the field dressings",
        toast: "AMMUNITION AND DRESSINGS",
        items: [
          { id: "wooden_military_crate", dx: 0, dz: 0, rot: 0 },
          { id: "ammo_box", dx: 0.9, dz: 0.2, rot: 0.4 },
        ],
      },
    ],

    stories: [
      {
        x: 11, z: 20, rot: -0.5,
        items: [
          { id: "pot_enamel_01", dx: 0, dz: 0, rot: 0 },
          { id: "can_rusted", dx: 0.6, dz: 0.3, rot: 1.2, tilt: 1.5 },
          { id: "Lantern_01", dx: -0.5, dz: 0.2, rot: 0.4 },
        ],
        letter: {
          dx: 0.1, dz: 0.8,
          title: "A letter, half finished",
          caption: "In pencil, on the back of a ration list.",
          body: [
            "Dear Papa — the doctor sahib says the cold here is worse than the bullets, and I think he is right. My feet have not been warm since we came up.",
            "We are going up again tonight. Everyone is quiet the way they are before a match, you know, when nobody wants to say anything that might bring bad luck.",
            "When this is over I want to sit on our roof with you and eat Ma's rajma and not climb anything for a year.",
          ],
        },
      },
      {
        x: -6, z: -42, rot: 0.3,
        items: [
          { id: "wooden_military_crate", dx: 0, dz: 0, rot: 0.2 },
          { id: "vintage_radio_transceiver", dx: 0.7, dz: 0.3, rot: -0.4 },
        ],
        letter: {
          dx: 0.2, dz: 0.8, kind: "slate",
          title: "Range cards",
          caption: "Pinned under a stone beside a firing slit.",
          body: [
            "Sketches of the valley below, every fold of ground drawn and numbered, with the distance to each written beside it. The path up the shoulder is drawn in heavy pencil and gone over again and again.",
          ],
        },
      },
    ],

    structures: [
      { kind: "sandbagLine", x: 4, z: 22, w: 3.5, rot: 0.1 },
      { kind: "bunker", x: 8, z: 3, w: 4, d: 2.4, h: 1.4 },
      { kind: "sandbagLine", x: 3, z: 7, w: 5, rot: -0.2 },
      { kind: "sandbagLine", x: -3, z: -12, w: 6, rot: 0.1 },
      { kind: "sandbagLine", x: 2, z: -20, w: 5, rot: -0.15 },
      { kind: "bunker", x: -4, z: -38.5, w: 4, d: 2.4, h: 1.6 },
      { kind: "bunker", x: 7, z: -40.5, w: 4, d: 2.4, h: 1.6 },
      { kind: "sandbagLine", x: 2, z: -33, w: 8, rot: 0 },
    ],

    objectives: [
      {
        type: "reach",
        text: "Climb the lower slopes in the dark",
        x: 4, z: 24, radius: 4,
      },
      {
        type: "clear",
        text: "Take the outpost on the shoulder",
        x: 6, z: 4, radius: 11,
        enemies: [
          { type: "rifleman", x: 4, z: 2.5 },
          { type: "rifleman", x: 10, z: 5 },
          { type: "heavy", x: 7.5, z: 1 },
          { type: "rifleman", x: 1, z: 0 },
        ],
        leash: 6,
      },
      {
        type: "clear",
        text: "First light — a sniper on the western crag has the section pinned. Find him.",
        enemies: [
          {
            type: "sniper", x: -30, z: -20,
            hides: [{ x: -30, z: -20 }, { x: -36, z: -8 }, { x: -24, z: -32 }],
          },
        ],
        duel: {
          barks: [
            "Sniper! Everybody down — stay down!",
            "He's on the crag to the west. I can't get a line on him from here — he's yours, sir.",
            "Watch for the glint off his scope. When it stays lit, he's on you — get down.",
          ],
          done: "He's down. Good shooting, sir. Let's move.",
        },
      },
      {
        type: "reach",
        text: "Climb to Flat Top",
        x: -2, z: -16, radius: 5,
      },
      {
        type: "survive",
        text: "Hold Flat Top — they're counter-attacking",
        spawns: [
          { x: -16, z: -30 }, { x: 12, z: -32 }, { x: 0, z: -38 }, { x: -22, z: -16 }, { x: 18, z: -18 },
        ],
        waves: [
          ["rifleman", "rifleman", "charger", "rifleman"],
          ["rifleman", "charger", "heavy", "rifleman", "charger"],
          ["rifleman", "marksman", "rifleman", "charger", "rifleman"],
        ],
      },
      {
        type: "clear",
        text: "Take the summit of Point 4875",
        x: 2, z: -39, radius: 13,
        enemies: [
          { type: "heavy", x: -4, z: -41 },
          { type: "heavy", x: 7, z: -43 },
          { type: "rifleman", x: -1, z: -34.5 },
          { type: "rifleman", x: 5, z: -35 },
          { type: "rifleman", x: -9, z: -40 },
          { type: "marksman", x: 2, z: -47 },
          { type: "charger", x: 3, z: -42 },
        ],
        leash: 6,
      },
    ],

    debrief: [
      "Point 4875 stands over the Mushkoh valley, west of Dras, and from it the enemy could watch the valley and the road beyond. Between 4 and 7 July 1999, 13 JAK Rifles fought to take it back.",
      "On 4 July, Rifleman Sanjay Kumar volunteered to lead the column attacking Area Flat Top, a feature on the Point 4875 massif. Wounded, he charged an enemy post and kept fighting, and Flat Top was taken. He was awarded the Param Vir Chakra, and he survived.",
      "The enemy counter-attacked. Captain Vikram Batra, who had been unwell and could have stayed back, volunteered to lead his company into the fight for the ridge. He was killed on 7 July 1999 while going to the aid of a wounded officer, and was awarded the Param Vir Chakra posthumously. Point 4875 now carries his name: Batra Top.",
      "The heights above the Mushkoh valley were cleared, and the fighting in Kargil ended later that month. India marks 26 July as Kargil Vijay Diwas.",
    ],

    memorial: {
      eyebrow: "IN MEMORY",
      name: "Captain Vikram Batra",
      award: "Param Vir Chakra (posthumous) · 13 JAK Rifles",
      lines: [
        "Born 9 September 1974 in Palampur, Himachal Pradesh. Killed in action on Point 4875 on 7 July 1999. He was twenty-four.",
        "Before Point 4875 he led the capture of Point 5140 in the Dras sector. The peak where he fell is now called Batra Top.",
        "He is not portrayed in this game. His name is here so that it is remembered.",
      ],
      foot: "And for everyone who did not come down from the heights",
    },
  },
];
