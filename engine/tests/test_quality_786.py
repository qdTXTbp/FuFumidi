from eval_quality import eval_pair, load_midi, match_notes, onset_f1, pedal_f1, write_midi


def test_cross_track_programs_retrigger_and_pedal(tmp_path):
    def n(t, off, pitch, ch, program):
        return dict(start=t, end=off, pitch=pitch, channel=ch, program=program, velocity=87)
    notes = [n(.1, .3, 60, 0, 0), n(.2, .5, 60, 0, 0), n(.4, .8, 64, 1, 24)]
    pedals = [dict(time=t, channel=ch, value=v) for t, ch, v in (
        (0, 0, 127), (.2, 1, 64), (.6, 0, 0), (.9, 1, 0))]
    a = write_midi(tmp_path/"a.mid", notes, pedals)
    b = write_midi(tmp_path/"b.mid", [dict(m, program=24-m["program"]) for m in notes], pedals)
    assert len(load_midi(a)["notes"]) == 3
    r = eval_pair(a, b)
    assert r["note"]["f1"] == r["channel"]["f1"] == r["pedal"]["f1"] == 1
    assert r["instrument"]["f1"] == 0
    assert r["instrument"]["groups"]["0"]["expected"] == 2
    assert pedal_f1(pedals, [dict(m, channel=1-m["channel"]) for m in pedals])["f1"] == 0


def test_feasible_order_and_exact_threshold():
    def events(*times):
        return [dict(start=t, pitch=60) for t in times]
    assert match_notes(events(.11, .15), events(.075, .12)) == 2
    assert match_notes(events(.10, .11), events(.1)) == 1
    assert onset_f1(events(.024), events(.076))["f1"] == 0
