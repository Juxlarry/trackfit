export const trackingTypeDefs = /* GraphQL */ `
  enum MuscleGroup {
    CHEST
    BACK
    SHOULDERS
    BICEPS
    TRICEPS
    LEGS
    GLUTES
    CORE
    FULL_BODY
    CARDIO
    OTHER
  }

  enum MilestoneType {
    HEAVIEST_SET
    ESTIMATED_1RM
    MOST_REPS_AT_WEIGHT
  }

  type WeightEntry {
    id: ID!
    recordedAt: String!
    weightKg: Float!
    bodyFatPercent: Float
  }

  type Exercise {
    id: ID!
    name: String!
    muscleGroup: MuscleGroup!
    equipment: String
    isCustom: Boolean!
  }

  type WorkoutTemplateExercise {
    order: Int!
    targetSets: Int!
    targetReps: Int!
    exercise: Exercise!
  }

  type WorkoutTemplate {
    id: ID!
    name: String!
    createdAt: String!
    exercises: [WorkoutTemplateExercise!]!
  }

  type SetLog {
    id: ID!
    setNumber: Int!
    reps: Int!
    weightKg: Float!
    rpe: Float
    exercise: Exercise!
  }

  type Milestone {
    id: ID!
    type: MilestoneType!
    value: Float!
    achievedAt: String!
    exercise: Exercise!
  }

  type WorkoutSession {
    id: ID!
    "The template (manual or generated) this session was done from."
    templateId: ID
    templateName: String
    setCount: Int!
    "Sum of weight x reps across all sets, in kg."
    volumeKg: Float!
    startedAt: String!
    durationMinutes: Int
    notes: String
    shareToClubs: Boolean!
    sets: [SetLog!]!
    milestones: [Milestone!]!
  }

  type Dashboard {
    latestWeight: WeightEntry
    weightTrend: [WeightEntry!]!
    recentSessions: [WorkoutSession!]!
    sessionsThisWeek: Int!
  }

  input LogWeightInput {
    weightKg: Float!
    bodyFatPercent: Float
    recordedAt: String
  }

  input WorkoutTemplateExerciseInput {
    exerciseId: ID!
    order: Int!
    targetSets: Int!
    targetReps: Int!
  }

  input CreateWorkoutTemplateInput {
    name: String!
    exercises: [WorkoutTemplateExerciseInput!]!
  }

  input SetLogInput {
    exerciseId: ID!
    setNumber: Int!
    reps: Int!
    weightKg: Float!
    rpe: Float
    "A one-off exercise swap: the planned exercise (in this session's template) this set replaces."
    replacesExerciseId: ID
    "Sets done as a superset share a group number (1, 2, …) within the workout."
    supersetGroup: Int
  }

  input LogWorkoutSessionInput {
    templateId: ID
    durationMinutes: Int
    notes: String
    shareToClubs: Boolean
    "ISO date-time. Lets a missed planned session be logged on its own day. Defaults to now."
    startedAt: String
    sets: [SetLogInput!]!
    "How each exercise felt (README, Exercise ease). Optional; one per exercise with a logged set."
    ratings: [ExerciseRatingInput!]
    "Today-only changes from Quick edits. Trimmed exercises are left out of progression."
    quickEdits: QuickEditsInput
  }

  "What Quick edits changed in this workout (README Weekly check-ins, quick edits and body checks)."
  input QuickEditsInput {
    "The time chosen with Save time."
    minutes: Int
    "Exercises Save time took a set off (they neither count as steady nor reset progression)."
    trimmedExerciseIds: [ID!]
    droppedExerciseIds: [ID!]
    removedExerciseIds: [ID!]
    addedExerciseIds: [ID!]
    "Equipment marked missing: Barbell, Bench, Cable, Machine, Dumbbell or Band."
    missingEquipment: [String!]
  }

  enum Ease { EASY OKAY HARD }

  input ExerciseRatingInput {
    exerciseId: ID!
    ease: Ease!
  }

  enum ActivityKind { CARDIO SPORT WARMUP MOBILITY ABS }
  enum Effort { EASY MODERATE HARD }

  type ActivityLog {
    id: ID!
    "YYYY-MM-DD"
    performedOn: String!
    kind: ActivityKind!
    "WALK, RUN, CYCLE, SWIM, HIKE, ROW, SKIP, FOOTBALL, BASKETBALL, DANCE, WARMUP, MOBILITY, ABS"
    activityType: String!
    durationMinutes: Int!
    distanceKm: Float
    kcal: Int
    "True when calories were estimated from MET x weight x time x effort rather than entered."
    kcalEstimated: Boolean!
    avgHeartRate: Int
    effort: Effort
    "Walks and runs: OUTDOOR or TREADMILL."
    setting: ActivitySetting!
    "Treadmill incline, 0 to 15%."
    inclinePct: Float
  }

  enum ActivitySetting { OUTDOOR TREADMILL }

  input LogActivityInput {
    performedOn: String!
    activityType: String!
    durationMinutes: Int!
    distanceKm: Float
    "From a watch. Leave empty to estimate."
    kcal: Int
    avgHeartRate: Int
    effort: Effort
    "Walks and runs only. Defaults to OUTDOOR."
    setting: ActivitySetting
    "Treadmill only, 0 to 15%."
    inclinePct: Float
  }

  input ProgressPhotoInput {
    "Day 1, Week 3 or Week 6."
    slot: String!
    "When the file was saved (ISO 8601)."
    savedAt: String!
  }

  enum BodyFatMethod {
    "The illustrated slider."
    VISUAL
    "US Navy tape method: waist and neck (and hips for women), with your height."
    NAVY
  }
  "A body check (README Weekly check-ins, quick edits and body checks): one per day. Photos live in Firebase Storage."
  type BodyCheck {
    id: ID!
    checkedOn: String!
    cycleNumber: Int
    "Day 1, Week 3 or Week 6 when within 3 days of it; its photos are that slot's. Null for an extra entry."
    slot: String
    bodyFatPct: Float
    method: BodyFatMethod
    waistCm: Float
    neckCm: Float
    hipCm: Float
    chestCm: Float
    armCm: Float
    thighCm: Float
  }
  input BodyCheckInput {
    checkedOn: String!
    method: BodyFatMethod
    "With VISUAL: the slider's value. With NAVY it's worked out from the measurements."
    bodyFatPct: Float
    waistCm: Float
    neckCm: Float
    hipCm: Float
    chestCm: Float
    armCm: Float
    thighCm: Float
  }

  extend type Query {
    "Body checks, newest first."
    bodyChecks(from: String, to: String): [BodyCheck!]!
    weightHistory(limit: Int = 90): [WeightEntry!]!
    exercises(search: String): [Exercise!]!
    workoutTemplates: [WorkoutTemplate!]!
    workoutHistory(limit: Int = 20): [WorkoutSession!]!
    dashboard: Dashboard!
    "Sessions started between two dates (YYYY-MM-DD, inclusive)."
    workoutSessionsBetween(from: String!, to: String!): [WorkoutSession!]!
    activityLogs(from: String!, to: String!): [ActivityLog!]!
  }

  extend type Mutation {
    "Saves the day's body check; saving the same day again replaces it."
    saveBodyCheck(input: BodyCheckInput!): BodyCheck!
    deleteBodyCheck(id: ID!): Boolean!
    logWeight(input: LogWeightInput!): WeightEntry!
    createWorkoutTemplate(input: CreateWorkoutTemplateInput!): WorkoutTemplate!
    logWorkoutSession(input: LogWorkoutSessionInput!): WorkoutSession!
    logActivity(input: LogActivityInput!): ActivityLog!
    deleteActivity(id: ID!): Boolean!
    "The photo slots that hold a photo right now. Sent whenever Progress loads, so photo reminders skip slots already done."
    syncProgressPhotos(photos: [ProgressPhotoInput!]!): Boolean!
  }
`;
