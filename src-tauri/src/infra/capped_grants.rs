//! The bounded grant loop shared by the native file drop handlers.

/// What became of the paths of one drop.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct CappedGrants<T> {
    /// Grants in path order.
    pub(crate) granted: Vec<T>,
    /// Paths over the limit, which were not tried.
    pub(crate) skipped: u32,
    /// Paths that were tried and refused.
    pub(crate) failed: u32,
}

pub(crate) fn saturating_u32(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

/// Grants the first `max` paths in order. A refused path is counted, never fatal; a caller that
/// wants the cause logs it inside `grant`.
pub(crate) fn grant_capped<P, T, E>(
    paths: Vec<P>,
    max: usize,
    mut grant: impl FnMut(P) -> Result<T, E>,
) -> CappedGrants<T> {
    let skipped = saturating_u32(paths.len().saturating_sub(max));
    let mut granted = Vec::with_capacity(paths.len().min(max));
    let mut failed = 0u32;
    for path in paths.into_iter().take(max) {
        match grant(path) {
            Ok(grant) => granted.push(grant),
            Err(_) => failed = failed.saturating_add(1),
        }
    }
    CappedGrants {
        granted,
        skipped,
        failed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grants_up_to_the_limit_in_order_and_counts_the_rest() {
        let mut tried = Vec::new();
        let outcome = grant_capped(vec![1, 2, 3, 4, 5], 3, |path| {
            tried.push(path);
            if path == 2 {
                Err(())
            } else {
                Ok(path * 10)
            }
        });
        assert_eq!(tried, [1, 2, 3]);
        assert_eq!(
            outcome,
            CappedGrants {
                granted: vec![10, 30],
                skipped: 2,
                failed: 1,
            }
        );
    }

    #[test]
    fn nothing_is_skipped_at_or_below_the_limit() {
        for paths in [vec![], vec![1], vec![1, 2]] {
            let outcome = grant_capped(paths.clone(), 2, Ok::<_, ()>);
            assert_eq!(
                outcome,
                CappedGrants {
                    granted: paths,
                    skipped: 0,
                    failed: 0,
                }
            );
        }
    }

    #[test]
    fn conversion_saturates() {
        assert_eq!(saturating_u32(7), 7);
        assert_eq!(saturating_u32(usize::MAX), u32::MAX);
    }
}
