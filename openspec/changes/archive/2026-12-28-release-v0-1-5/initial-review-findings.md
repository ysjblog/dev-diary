# Initial review findings

Reviewer /root/release_initial; REJECT; all four mandatory lenses returned structured findings.

- R1 high integration_authority: App launch automatically starts background resume; zero-message promise needs eligibility/no-lease preflight and before/after state/observer proof.
- R2 medium failure_recovery: no existing App; distinguish fresh install and protect DB plus LaunchAgent files/registration state.
- R3 medium compatibility: releaseDistribution fixed version must change with metadata.
- R4 medium rollout: npm ci root/core on locked Node22, reject untracked bundle source and verify packaged blobs.
- R5 medium rollout: output/release delivery path and digest equality required.

Owner applies one consolidated spec-only pass. No initial pass is inferred from the earlier quota error.
