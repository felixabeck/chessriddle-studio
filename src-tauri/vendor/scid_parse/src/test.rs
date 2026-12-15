use crate::{Game, IndexEntry, ScidDatabase, Variation};
use pretty_assertions::{assert_eq, assert_ne};
use shakmaty::{Chess, Position};
use std::borrow::Cow;
use std::collections::HashSet;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};

const EVENT_DATE: Cow<'static, str> = Cow::Borrowed("EventDate");

#[test]
fn test_subset() {
    println!("v4");
    let v4 = ScidDatabase::new_v4(
        r"C:\Users\arnsh\Downloads\LumbrasGigabase_OTB_si4\LumbrasGigaBase_OTB",
    )
    .unwrap();
    println!("v5");
    let v5 = ScidDatabase::new_v5(
        r"C:\Users\arnsh\Downloads\LumbrasGigabase_OTB_si5\LumbrasGigaBase_OTB",
    )
    .unwrap();
    println!("done");

    //let n = 7152801;
    let subset = [7152801usize, 7265971, 7417602, 7962528];

    for n in subset {
        println!("n={n}");
        let l = v4.get_game(n).unwrap().unwrap();
        let r = v5.get_game(n).unwrap().unwrap();

        println!("mainline: {}", l.mainline == r.mainline);
        println!("start: {}", l.starting_position == r.starting_position);
        println!("tags: {}", l.pgn_tags == r.pgn_tags);

        println!("{}/{}", l.pgn_tags.len(), r.pgn_tags.len());

        let r_tags = r.pgn_tags.keys().collect::<HashSet<_>>();
        let l_tags = l.pgn_tags.keys().collect::<HashSet<_>>();
        println!("{:?}", &r_tags - &l_tags);

        //println!("{:?}", l.pgn_tags);
        //println!("{:?}", r.pgn_tags);
        let mut lp = l.pgn_tags().iter().collect::<Vec<_>>();
        let mut rp = r.pgn_tags().iter().collect::<Vec<_>>();

        lp.sort_by_key(|x| x.0);
        rp.sort_by_key(|x| x.0);

        for p in lp {
            println!("{p:?}");
        }
        println!("------------");
        for p in rp {
            println!("{p:?}");
        }
    }
}

#[test]
fn test_index() {
    println!("v4");
    let v4 = ScidDatabase::new_v4(
        r"C:\Users\arnsh\Downloads\LumbrasGigabase_OTB_si4\LumbrasGigaBase_OTB",
    )
    .unwrap();
    println!("v5");
    let v5 = ScidDatabase::new_v5(
        r"C:\Users\arnsh\Downloads\LumbrasGigabase_OTB_si5\LumbrasGigaBase_OTB",
    )
    .unwrap();
    println!("done");

    assert_eq!(v4.len(), v5.len());

    for i in 0..v4.len() {
        //println!("{i}");
        let l = v4.get_index_entry(i).unwrap();
        let r = v5.get_index_entry(i).unwrap();

        assert_eq!(l.offset(), r.offset());
        assert_eq!(l.len(), r.len());
        assert_eq!(l.white_id(), r.white_id());
        assert_eq!(l.white_elo(), r.white_elo());
        assert_eq!(l.white_rating_type_code(), r.white_rating_type_code());
        assert_eq!(l.white_rating_type(), r.white_rating_type());
        assert_eq!(l.black_id(), r.black_id());
        assert_eq!(l.black_elo(), r.black_elo());
        assert_eq!(l.black_rating_type_code(), r.black_rating_type_code());
        assert_eq!(l.black_rating_type(), r.black_rating_type());
        assert_eq!(l.event_id(), r.event_id());
        assert_eq!(l.site_id(), r.site_id());
        assert_eq!(l.round_id(), r.round_id());
        assert_eq!(l.result(), r.result());
        assert_eq!(l.result_code(), r.result_code());
        assert_eq!(l.date(), r.date());
        assert_eq!(l.date_string(), r.date_string());
        if l.event_date() != 0 {
            assert_eq!(l.event_date(), r.event_date());
            assert_eq!(l.event_date_string(), r.event_date_string());
        }
        assert_eq!(l.eco_code(), r.eco_code());
        assert_eq!(l.eco_string(), r.eco_string());
        assert_eq!(l.variation_count(), r.variation_count());
        assert_eq!(l.nag_count(), r.nag_count());
        assert_eq!(l.comment_count(), r.comment_count());
        assert_eq!(l.flags_code(), r.flags_code());
        assert_eq!(l.user_flags_code(), r.user_flags_code());

        if (i + 1) % 100000 == 0 {
            println!("{}", i + 1);
        }
    }
}

#[test]
fn test_all() {
    println!("v4");
    let v4 = ScidDatabase::new_v4(
        r"C:\Users\arnsh\Downloads\LumbrasGigabase_OTB_si4\LumbrasGigaBase_OTB",
    )
    .unwrap();
    println!("v5");
    let v5 = ScidDatabase::new_v5(
        r"C:\Users\arnsh\Downloads\LumbrasGigabase_OTB_si5\LumbrasGigaBase_OTB",
    )
    .unwrap();
    println!("done");
    let total = v4.len();

    assert_eq!(v4.len(), v5.len());

    let mut l_gts = Vec::new();

    let mut n = 0;
    let mut eq = 0;
    let mut l_gt = 0;
    let mut r_gt = 0;
    //for (l, r) in v4.iter().zip(v5.iter()) {
    for i in n..total {
        //let l = l.unwrap();
        //let r = r.unwrap();
        let l = v4.get_game(i).unwrap().unwrap();
        let r = v5.get_game(i).unwrap().unwrap();

        //assert_eq!(l, r);
        if l == r {
            eq += 1;
        } else {
            assert_eq!(l.mainline, r.mainline);
            assert_eq!(l.starting_position, r.starting_position);

            let lk = l.pgn_tags.keys().collect::<HashSet<_>>();
            let rk = r.pgn_tags.keys().collect::<HashSet<_>>();

            assert!(lk.is_subset(&rk) || rk.is_subset(&lk));

            let union = &lk & &rk;
            for k in union.iter() {
                assert_eq!(l.pgn_tags.get(*k), r.pgn_tags.get(*k));
            }

            //let event_date = HashSet::from([&std::borrow::Cow::from("EventDate")]);
            let event_date = HashSet::from([&EVENT_DATE]);
            let diff = if lk.len() > rk.len() {
                l_gt += 1;
                l_gts.push(i);
                &lk - &union
            } else {
                r_gt += 1;
                &rk - &union
            };
            assert_eq!(&diff, &event_date);
        }

        n += 1;
        if n % 10000 == 0 {
            println!("{n}/{total}: eq={eq}/l_gt={l_gt}/r_gt={r_gt}");
        }
    }
    println!("eq={eq}/l_gt={l_gt}/r_gt={r_gt}");
    for i in l_gts {
        println!("{i}");
    }
}

#[test]
fn test_eco() {
    let v4 = ScidDatabase::new_v4(
        r"C:\Users\arnsh\Downloads\LumbrasGigabase_OTB_si4\LumbrasGigaBase_OTB",
    )
    .unwrap();
    let mut iter = v4.iter();
    for _ in 0..50 {
        let g = iter.next().unwrap().unwrap();
        println!("{}", g.pgn_tags().get("ECO").unwrap());
    }
}

#[test]
fn test_pgn() {
    //let db = crate::ScidDatabaseV4::new("2700").unwrap();
    let db = ScidDatabase::new_v4("2700").unwrap();
    let mut pgn_reader = BufReader::new(File::open("2700.pgn").unwrap());
    // Skip BOM.
    let mut buf = [0; 3];
    pgn_reader.read(&mut buf).unwrap();
    let mut n = 0u32;

    for game in db.iter() {
        let game = game.unwrap();
        let mut ours = dump_pgn(&game);
        let mut theirs = get_one_game(&mut pgn_reader);
        ours.0.sort();
        theirs.0.sort();
        if ours != theirs {
            println!("i={n}");
            assert_eq!(ours, theirs);
        }

        n += 1;
        if n % 1000 == 0 {
            println!("{n}");
        }
    }
}

fn dump_pgn(game: &Game) -> (Vec<String>, String) {
    let mut tags = Vec::new();
    let mut out = String::new();

    for (tag, value) in game.pgn_tags.iter() {
        tags.push(format!("[{tag} \"{value}\"]"));
    }

    push_variation(&game.mainline, &mut out, 0, Chess::new());
    out.push_str(game.pgn_tags.get("Result").unwrap());

    (tags, out)
}

fn push_variation(variation: &Variation, out: &mut String, ply: usize, mut position: Chess) {
    if let Some(comment) = &variation.initial_comment {
        out.push_str(&format!("{{{comment}}} \r\n"));
    }

    let mut did_comment = ply % 2 != 0;
    for (i, m) in std::iter::zip(ply.., variation.moves.iter()) {
        if i % 2 == 0 {
            out.push_str(&format!("{}. ", i / 2 + 1))
        } else if did_comment {
            out.push_str(&format!("{}. ... ", i / 2 + 1))
        }

        did_comment = false;
        let ms = m.m.as_shakmaty().unwrap();
        let san = shakmaty::san::SanPlus::from_move(position.clone(), &ms);
        out.push_str(&format!("{san} "));

        for nag in m.nags.iter() {
            out.push_str(&format!("${nag} "))
        }

        if let Some(comment) = &m.comment {
            out.push_str(&format!("{{{comment}}} "));
            did_comment = true;
        }

        for variation in m.variations.iter() {
            out.push_str("( ");
            push_variation(variation, out, i, position.clone());
            out.push_str(") ");
        }

        position.play_unchecked(&ms);
    }
}

fn get_one_game(reader: &mut BufReader<File>) -> (Vec<String>, String) {
    let mut tags = Vec::new();
    let mut out = String::new();
    let mut line = String::new();
    loop {
        line.clear();
        let len = reader.read_line(&mut line).unwrap();
        if len == 0 {
            return (tags, out);
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        tags.push(line.to_string())
    }

    loop {
        line.clear();
        let len = reader.read_line(&mut line).unwrap();
        if len == 0 {
            return (tags, out);
        }
        if line.trim_end().is_empty() {
            break;
        }
        out.push_str(&line);
    }

    (tags, out.trim_end().to_string())
}
