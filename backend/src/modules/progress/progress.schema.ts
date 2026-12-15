export const progressTypeDefs = /* GraphQL */ `
  type BoardTraining {
    sessions: Int!
    sets: Int!
    "Sets in the planned session for that weekday (0 on rest days)."
    plannedSets: Int!
    volumeKg: Float!
    minutes: Int!
    prs: Int!
    avgRpe: Float
    "Local hour each session started (for the when-you-train map)."
    hours: [Int!]!
    names: [String!]!
  }

  type BoardMovement { minutes: Int! distanceKm: Float! kcal: Int! kinds: [String!]! }

  "A planned meal: EATEN, SWAPPED (eaten, swapped dish), MISSED (past, not ticked) or OPEN (today, not yet)."
  type BoardMeal { slot: String! name: String! status: String! }

  "Meals eaten from the plan. Not true intake: there is no free-form food log."
  type BoardNutrition {
    slots: Int!
    eaten: Int!
    swapped: Int!
    kcalEaten: Int!
    proteinEaten: Int!
    kcalTarget: Int!
    proteinTarget: Int!
    meals: [BoardMeal!]!
  }

  type BoardBody {
    weightKg: Float
    avg7Kg: Float
    "Projected weight for the day, when the goal has a pace."
    expectedKg: Float
  }

  "Points out of 100, weighted by the user's goal."
  type DayScore { total: Int! training: Int! nutrition: Int! movement: Int! body: Int! }

  type BoardDay {
    date: String!
    cycleNumber: Int
    future: Boolean!
    "Inside a break the user resumed from: not scored, not missed."
    paused: Boolean!
    planned: Boolean!
    plannedName: String
    training: BoardTraining!
    movement: BoardMovement!
    nutrition: BoardNutrition
    body: BoardBody!
    "Null for future days, days outside a cycle and days in a break."
    score: DayScore
    "PR, WEIGH_IN, CYCLE_START, CYCLE_END, RESUMED"
    markers: [String!]!
  }

  type BoardCycle {
    cycleNumber: Int!
    startDate: String!
    "The last day this cycle was the plan."
    endDate: String!
    status: String!
    daysPerWeek: Int!
    splitLabel: String!
    sessionWeekdays: [Int!]!
    pauses: [PlanPause!]!
    kcalTarget: Int
    proteinTarget: Int
    startKg: Float
    endKg: Float
  }

  type BoardLiftWeek { weekStart: String! e1rmKg: Float! }
  type BoardLift { exerciseId: ID! name: String! weeks: [BoardLiftWeek!]! }
  type BoardMuscleWeek { weekStart: String! muscle: String! sets: Int! }
  type ScoreWeights { training: Int! nutrition: Int! movement: Int! body: Int! }

  type BoardGoal {
    goal: GoalType!
    targetKg: Float
    journeyStartKg: Float
    cycleStartKg: Float
    currentKg: Float
    weeklyRateKg: Float!
    "Share of the way from the first cycle's start weight to the target, 0 to 1."
    attainment: Float
    weights: ScoreWeights!
  }

  type ProgressBoard {
    from: String!
    to: String!
    "The user's today, in their time zone."
    today: String!
    timeZone: String
    days: [BoardDay!]!
    cycles: [BoardCycle!]!
    lifts: [BoardLift!]!
    muscles: [BoardMuscleWeek!]!
    goal: BoardGoal!
  }

  extend type Query {
    "Everything the 3D progress board shows, one record per local day. Defaults to the whole history; at most 400 days."
    progressBoard(from: String, to: String): ProgressBoard!
  }
`;
