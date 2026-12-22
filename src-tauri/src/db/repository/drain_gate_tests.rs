use super::*;

#[test]
fn close_refuses_tickets_until_reopened() {
    let gate = Arc::new(DrainGate::default());
    gate.close();
    assert!(gate.enter().is_none());
    gate.reopen();
    assert!(gate.enter().is_some());
}

#[test]
fn wait_drained_blocks_until_the_held_ticket_is_dropped() {
    let gate = Arc::new(DrainGate::default());
    let ticket = gate.enter().expect("open gate issues a ticket");
    let dropped_at = std::sync::OnceLock::new();
    gate.close();
    std::thread::scope(|scope| {
        let release_record = &dropped_at;
        let started = spawn_after_release_delay(scope, move || {
            release_record
                .set(Instant::now())
                .expect("ticket release is recorded once");
            drop(ticket);
        });

        let result = gate.wait_drained(Duration::from_secs(10), None, "t");
        let returned_at = Instant::now();
        assert_eq!(gate.snapshot().outstanding, 0);
        assert!(result.is_ok());
        let dropped_at = dropped_at
            .get()
            .expect("ticket release must be recorded before drain returns");
        assert!(
            returned_at >= *dropped_at,
            "drain wait returned before ticket release was recorded"
        );
        assert!(started.elapsed() >= RELEASE_DELAY);
    });
    assert_eq!(gate.snapshot().outstanding, 0);
}

#[test]
fn wait_drained_reports_deadline_without_reopening_gate() {
    let gate = Arc::new(DrainGate::default());
    let _ticket = gate.enter().expect("open gate issues a ticket");
    gate.close();

    assert!(matches!(
        gate.wait_drained(
            Duration::from_millis(50),
            None,
            "drain timed out"
        ),
        Err(Error::Conflict(message)) if message == "drain timed out"
    ));
    assert!(gate.snapshot().closed);
}

#[test]
fn wait_drained_observes_an_already_cancelled_token() {
    let gate = Arc::new(DrainGate::default());
    let _ticket = gate.enter().expect("open gate issues a ticket");
    gate.close();
    let cancellation = CancellationToken::new();
    cancellation.cancel();

    assert!(matches!(
        gate.wait_drained(Duration::from_secs(10), Some(&cancellation), "t"),
        Err(Error::Cancellation)
    ));
}

#[test]
fn wait_drained_reports_cancellation_even_when_already_drained() {
    let gate = Arc::new(DrainGate::default());
    gate.close();
    let cancellation = CancellationToken::new();
    cancellation.cancel();

    assert!(matches!(
        gate.wait_drained(Duration::from_secs(1), Some(&cancellation), "t"),
        Err(Error::Cancellation)
    ));
}
