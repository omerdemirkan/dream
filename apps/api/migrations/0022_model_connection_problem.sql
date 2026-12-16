-- Why the provider turned a plan away when a turn tried to run on it (`PlanProblem`: plan | signIn), set with
-- status failed or expired by `Connections.refuseModel`; null for a sign-in that lapsed or never finished.
ALTER TABLE model_connections ADD COLUMN problem TEXT;
