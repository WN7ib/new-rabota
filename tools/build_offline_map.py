#!/usr/bin/env python3
"""Build a pedestrian graph from a licensed local OpenStreetMap .osm XML extract.
No tile scraping or invented roads. Output data remains ODbL 1.0.
For prototype use: not complete turn-by-turn navigation.
"""
import argparse
import json
import xml.etree.ElementTree as ET
from pathlib import Path

WALKABLE = {
    "residential", "living_street", "pedestrian", "footway", "path", "steps",
    "service", "unclassified", "tertiary", "tertiary_link", "secondary",
    "secondary_link", "primary", "primary_link", "track"
}
DENIED = {"no", "private", "customers", "delivery", "permit", "agricultural", "forestry"}
# conservative: don't route through physical barriers unless foot access is explicit
BLOCKING = {"gate", "lift_gate", "swing_gate", "fence", "wall", "block", "chain", "stile", "turnstile"}

def build(source):
    nodes, blocked, ways = {}, set(), []
    for _, elem in ET.iterparse(source, events=("end",)):
        if elem.tag == "node":
            ident = int(elem.attrib["id"])
            lat, lon = float(elem.attrib["lat"]), float(elem.attrib["lon"])
            if 50.9 <= lat <= 52.1 and 45.0 <= lon <= 47.2:
                tags = {x.attrib["k"]: x.attrib["v"] for x in elem.findall("tag")}
                nodes[ident] = (round(lat, 6), round(lon, 6))
                if tags.get("foot") in DENIED or (tags.get("foot") not in {"yes", "designated", "permissive"} and
                    (tags.get("access") in DENIED or tags.get("barrier") in BLOCKING)):
                    blocked.add(ident)
            elem.clear()
        elif elem.tag == "way":
            tags = {x.attrib["k"]: x.attrib["v"] for x in elem.findall("tag")}
            foot = tags.get("foot", "")
            if (tags.get("highway") in WALKABLE and tags.get("area") != "yes"
                and foot not in DENIED and (foot in {"yes", "designated", "permissive"} or tags.get("access") not in DENIED)
                and not tags.get("foot:conditional") and not tags.get("access:conditional")
                and tags.get("oneway:foot") not in {"yes", "1", "-1"}):
                ways.append([int(x.attrib["ref"]) for x in elem.findall("nd")])
            elem.clear()
        elif elem.tag == "relation":
            elem.clear()
    edges = set()
    for way in ways:
        for a,b in zip(way,way[1:]):
            if a != b and a in nodes and b in nodes and a not in blocked and b not in blocked:
                edges.add(tuple(sorted((a,b))))
    ids = sorted({n for edge in edges for n in edge})
    if not 2 <= len(ids) <= 150000 or not 1 <= len(edges) <= 300000:
        raise ValueError("Empty or too large; supply a smaller city extract")
    idx = {n:i for i,n in enumerate(ids)}
    return {"version":1,"source":"OpenStreetMap contributors","license":"ODbL-1.0",
            "nodes":[nodes[n] for n in ids],"edges":[[idx[a],idx[b]] for a,b in sorted(edges)]}

def main():
    p=argparse.ArgumentParser()
    p.add_argument("source",type=Path)
    p.add_argument("output",type=Path)
    args=p.parse_args()
    pack=build(args.source)
    raw=json.dumps(pack,ensure_ascii=False,separators=(",",":")).encode("utf-8")
    if len(raw)>24*1024*1024: raise ValueError("Pack exceeds app limit")
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_bytes(raw)
    print(len(pack["nodes"]), "nodes;",len(pack["edges"]),"edges;",len(raw),"bytes")

if __name__=="__main__":
    main()
