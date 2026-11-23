import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { DetailDrawer } from "@/features/block-detail/DetailDrawer";
import { DEFAULT_FILTERS } from "@/shared/lib/constants";
import { I18nProvider } from "@/shared/lib/i18n";
import type { AddressDetail, BlockSummary, ComparisonArtifact } from "@/types/data";

const mockBlock: BlockSummary = {
  addressKey: "test-block",
  town: "BEDOK",
  block: "101",
  streetName: "BEDOK NTH AVE 4",
  displayName: "BEDOK NORTH GREEN",
  coordinates: { lat: 1.3339, lng: 103.9372 },
  medianPrice: 545000,
  pricePerSqmMedian: 5924,
  transactionCount: 1,
  floorAreaRange: [92, 92],
  leaseCommenceRange: [1983, 1983],
  latestMonth: "2026-02",
  availableDateRange: ["2026-02", "2026-02"],
  flatTypes: ["4 ROOM"],
  flatModels: ["MODEL A"],
  flatTypeCohorts: {
    "4 ROOM": {
      transactionCount: 1,
      latestMonth: "2026-02",
      floorAreaRange: [92, 92],
      flatModels: ["MODEL A"],
    },
  },
  nearestMrt: {
    stationName: "BEDOK NORTH MRT STATION",
    distanceMeters: 400,
    walkingTimeSeconds: 320,
  },
  nearbyMrts: [
    { stationName: "BEDOK NORTH MRT STATION", distanceMeters: 400, walkingTimeSeconds: 320 },
    { stationName: "BEDOK MRT STATION", distanceMeters: 800, walkingTimeSeconds: 640 },
    { stationName: "BEDOK SOUTH MRT STATION", distanceMeters: 1200, walkingTimeSeconds: 960 },
  ],
};

const similarBlock: BlockSummary = {
  ...mockBlock,
  addressKey: "similar-block",
  block: "102",
  medianPrice: 552000,
  transactionCount: 6,
};

const mockComparison: ComparisonArtifact = {
  addressKey: "test-block",
  town: "BEDOK",
  flatType: "4 ROOM",
  amenities: {
    primarySchoolsWithin1km: 3,
    primarySchoolsWithin2km: 8,
    nearestPrimarySchoolMeters: 250,
    nearestPrimarySchools: [
      {
        name: "BEDOK PRIMARY SCHOOL",
        distanceMeters: 250,
      },
      {
        name: "BEDOK GREEN PRIMARY SCHOOL",
        distanceMeters: 450,
      },
      {
        name: "OPERA ESTATE PRIMARY SCHOOL",
        distanceMeters: 600,
      },
    ],
    hawkerCentresWithin1km: 2,
    nearestHawkerCentreMeters: 180,
    supermarketsWithin1km: 1,
    nearestSupermarketMeters: 320,
    parksWithin1km: 4,
    nearestParkMeters: 150,
  },
  percentileRanks: {
    pricePercentile: 65,
    pricePerSqmPercentile: 70,
    leasePercentile: 45,
    mrtDistancePercentile: 80,
    transactionCountPercentile: 55,
    recencyPercentile: 90,
  },
  generatedAt: "2026-04-22T00:00:00.000Z",
};

describe("DetailDrawer", () => {
  const writeText = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    writeText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("explains when an unsaved block cannot be added to a full shortlist", () => {
    render(
      <I18nProvider>
        <DetailDrawer
          selectedBlock={mockBlock}
          detail={null}
          comparison={mockComparison}
          isLoading={false}
          isComparisonLoading={false}
          isSaved={false}
          shortlistFull={true}
          remainingLeaseMin={null}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("button", { name: "Shortlist full" })).toBeDisabled();
  });

  it("renders amenity sections when comparison data is available", () => {
    render(
      <I18nProvider>
        <DetailDrawer
          selectedBlock={mockBlock}
          detail={null}
          comparison={mockComparison}
          isLoading={false}
          isComparisonLoading={false}
          isSaved={false}
          remainingLeaseMin={null}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    // Check that amenity sections are rendered
    expect(screen.getByText("Nearby Amenities")).toBeInTheDocument();
    expect(screen.getByText("Primary schools")).toBeInTheDocument();
    expect(screen.getByText("3 within 1km")).toBeInTheDocument();
    expect(screen.getByText("8 within 2km")).toBeInTheDocument();
    expect(screen.getByText("BEDOK PRIMARY SCHOOL")).toBeInTheDocument();
    expect(screen.getAllByText("Within 1km").length).toBeGreaterThan(0);
    expect(screen.getByText("250 m")).toBeInTheDocument();

    expect(screen.getByText("Hawkers")).toBeInTheDocument();
    expect(screen.getByText("2 within 1km")).toBeInTheDocument();

    expect(screen.getByText("Supermarkets")).toBeInTheDocument();
    expect(screen.getByText("1 within 1km")).toBeInTheDocument();

    expect(screen.getByText("Parks")).toBeInTheDocument();
    expect(screen.getByText("4 within 1km")).toBeInTheDocument();
  });

  it("renders MRT connectivity section with nearby stations", () => {
    render(
      <I18nProvider>
        <DetailDrawer
          selectedBlock={mockBlock}
          detail={null}
          comparison={mockComparison}
          isLoading={false}
          isComparisonLoading={false}
          isSaved={false}
          remainingLeaseMin={null}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    // Check that MRT connectivity card is rendered (label is inside the card)
    expect(screen.getByText("Connectivity")).toBeInTheDocument();
    expect(screen.getByText("BEDOK NORTH MRT STATION")).toBeInTheDocument();
    // Walking time replaces distance in the visible cell; distance is preserved
    // for screen readers via aria-label / title.
    expect(screen.getByText("5 min walk")).toBeInTheDocument();
    expect(screen.getByText("BEDOK MRT STATION")).toBeInTheDocument();
    expect(screen.getByText("11 min walk")).toBeInTheDocument();
    expect(screen.getByText("BEDOK SOUTH MRT STATION")).toBeInTheDocument();
    expect(screen.getByText("16 min walk")).toBeInTheDocument();
  });

  describe("published nearby MRT exits", () => {
    const detailWith = (nearbyMrtExits?: AddressDetail["nearbyMrtExits"]): AddressDetail => ({
      summary: { ...mockBlock, priceIqr: [500000, 600000], pricePerSqftMedian: 550 },
      recentTransactions: [],
      monthlyTrend: [],
      ...(nearbyMrtExits === undefined ? {} : { nearbyMrtExits }),
    });
    const renderWith = (detail: AddressDetail) => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      render(
        <I18nProvider>
          <DetailDrawer
            selectedBlock={mockBlock}
            detail={detail}
            comparison={mockComparison}
            isLoading={false}
            isComparisonLoading={false}
            isSaved={false}
            remainingLeaseMin={null}
            onClose={() => {}}
            onToggleShortlist={() => {}}
            allBlocks={[]}
            onSelectBlock={() => {}}
          />
        </I18nProvider>,
      );
      return fetchSpy;
    };
    /** Neither the capability probe nor the spatial endpoint: the drawer reads the detail it already has. */
    const expectNoNearbyRequest = (fetchSpy: ReturnType<typeof renderWith>) => {
      const urls = fetchSpy.mock.calls.map(([input]) =>
        String(input instanceof Request ? input.url : input),
      );
      expect(urls.filter((url) => /nearby-(capabilities|places)/.test(url))).toEqual([]);
    };

    it("renders the published exits of a detail that carries them, with no nearby request", () => {
      const fetchSpy = renderWith(
        detailWith([
          {
            stationName: "BEDOK NORTH MRT STATION",
            exitLabel: "E",
            distanceMeters: 212.4,
            exitId: "mrt_geojson:mrt_exit:21001",
          },
          {
            stationName: "BEDOK RESERVOIR MRT STATION",
            exitLabel: "Exit B",
            distanceMeters: 905,
            exitId: "mrt_geojson:mrt_exit:21002",
          },
        ]),
      );
      fireEvent.click(screen.getByRole("button", { name: "View nearby MRT exits" }));
      const items = screen.getByTestId("nearby-mrt-exits").querySelectorAll("li");
      expect([...items].map((item) => item.textContent)).toEqual([
        expect.stringMatching(/BEDOK NORTH MRT STATION.*E · 212/),
        expect.stringMatching(/BEDOK RESERVOIR MRT STATION.*Exit B · 905/),
      ]);
      expectNoNearbyRequest(fetchSpy);
    });

    it("renders “none within range” for a published empty list, with no nearby request", () => {
      const fetchSpy = renderWith(detailWith([]));
      fireEvent.click(screen.getByRole("button", { name: "View nearby MRT exits" }));
      expect(screen.getByText("No station exits found within 1.5 km.")).toBeInTheDocument();
      expectNoNearbyRequest(fetchSpy);
    });

    it("hides the section for a detail without the field, with no nearby request", async () => {
      const fetchSpy = renderWith(detailWith());
      // Give any effect a chance to run: none may probe or fetch.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(screen.queryByTestId("nearby-mrt-exits")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "View nearby MRT exits" }),
      ).not.toBeInTheDocument();
      // The existing walking-time evidence is still shown.
      expect(screen.getByText("BEDOK NORTH MRT STATION")).toBeInTheDocument();
      expectNoNearbyRequest(fetchSpy);
    });
  });

  describe("published nearby MRT exits for a block with no walking-time stations", () => {
    // `summary.nearbyMrts` is optional. A block without it still has a published exit list.
    const { nearbyMrts: _stations, ...blockWithoutStations } = mockBlock;
    const detailWith = (nearbyMrtExits?: AddressDetail["nearbyMrtExits"]): AddressDetail => ({
      summary: { ...blockWithoutStations, priceIqr: [500000, 600000], pricePerSqftMedian: 550 },
      recentTransactions: [],
      monthlyTrend: [],
      ...(nearbyMrtExits === undefined ? {} : { nearbyMrtExits }),
    });
    const renderWith = (detail: AddressDetail) => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      render(
        <I18nProvider>
          <DetailDrawer
            selectedBlock={blockWithoutStations}
            detail={detail}
            comparison={mockComparison}
            isLoading={false}
            isComparisonLoading={false}
            isSaved={false}
            remainingLeaseMin={null}
            onClose={() => {}}
            onToggleShortlist={() => {}}
            allBlocks={[]}
            onSelectBlock={() => {}}
          />
        </I18nProvider>,
      );
      return fetchSpy;
    };
    const expectNoNearbyRequest = (fetchSpy: ReturnType<typeof renderWith>) => {
      const urls = fetchSpy.mock.calls.map(([input]) =>
        String(input instanceof Request ? input.url : input),
      );
      expect(urls.filter((url) => /nearby-(capabilities|places)/.test(url))).toEqual([]);
    };

    it("renders a populated list under Connectivity, without a station card, and makes no nearby request", () => {
      const fetchSpy = renderWith(
        detailWith([
          {
            stationName: "BEDOK NORTH MRT STATION",
            exitLabel: "Exit A",
            distanceMeters: 412.3,
            exitId: "mrt_geojson:mrt_exit:21001",
          },
        ]),
      );
      expect(screen.getByText("Connectivity")).toBeInTheDocument();
      // No walking-time rows: the station name appears only once the published list is opened.
      expect(screen.queryByText("BEDOK NORTH MRT STATION")).not.toBeInTheDocument();
      expect(screen.queryByText(/min walk/)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "View nearby MRT exits" }));
      const items = screen.getByTestId("nearby-mrt-exits").querySelectorAll("li");
      expect([...items].map((item) => item.textContent)).toEqual([
        expect.stringMatching(/BEDOK NORTH MRT STATION.*Exit A · 412/),
      ]);
      expectNoNearbyRequest(fetchSpy);
    });

    it("renders “none within range” for a published empty list, and makes no nearby request", () => {
      const fetchSpy = renderWith(detailWith([]));
      expect(screen.getByText("Connectivity")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "View nearby MRT exits" }));
      expect(screen.getByText("No station exits found within 1.5 km.")).toBeInTheDocument();
      expectNoNearbyRequest(fetchSpy);
    });

    it("shows no Connectivity section when the detail has neither stations nor the field", () => {
      const fetchSpy = renderWith(detailWith());
      expect(screen.queryByText("Connectivity")).not.toBeInTheDocument();
      expect(screen.queryByTestId("nearby-mrt-exits")).not.toBeInTheDocument();
      expectNoNearbyRequest(fetchSpy);
    });
  });

  it("shows the shared weak-data label for low-sample blocks", () => {
    render(
      <I18nProvider>
        <DetailDrawer
          selectedBlock={mockBlock}
          detail={null}
          comparison={mockComparison}
          isLoading={false}
          isComparisonLoading={false}
          isSaved={false}
          remainingLeaseMin={null}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("Weak data")).toBeInTheDocument();
    expect(screen.getByText("Low sample size")).toBeInTheDocument();
  });

  it("labels a missing selected-type price as a block-wide fallback", async () => {
    vi.useRealTimers();
    render(
      <I18nProvider>
        <DetailDrawer
          selectedBlock={{ ...mockBlock, flatTypeCohorts: undefined }}
          detail={null}
          comparison={mockComparison}
          isLoading={false}
          isComparisonLoading={false}
          isSaved={false}
          remainingLeaseMin={null}
          filters={{ ...DEFAULT_FILTERS, flatType: "4 ROOM" }}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("Block-wide median")).toBeInTheDocument();
    expect(screen.getByText("Block-wide attributes")).toBeInTheDocument();
    expect(screen.queryByText(/\$\/sq ft/)).not.toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Trends" }), {
      button: 0,
      ctrlKey: false,
    });
    const trendSection = (await screen.findByText("Block-wide Price History")).closest("section");
    expect(trendSection).toHaveTextContent(/do not follow the active 4 ROOM filter/i);
    expect(screen.queryByText("Market Rank")).not.toBeInTheDocument();
  });

  it("does not add dense percentile rankings to the block decision view", () => {
    render(
      <I18nProvider>
        <DetailDrawer
          selectedBlock={{ ...mockBlock, flatTypes: ["4 ROOM", "5 ROOM"] }}
          detail={null}
          comparison={mockComparison}
          isLoading={false}
          isComparisonLoading={false}
          isSaved={false}
          remainingLeaseMin={null}
          filters={{ ...DEFAULT_FILTERS, flatType: "5 ROOM" }}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    expect(screen.queryByText("Market Percentiles")).not.toBeInTheDocument();
    expect(screen.queryByText("Price Rank")).not.toBeInTheDocument();
    expect(screen.queryByText("MRT Access Rank")).not.toBeInTheDocument();
  });

  it("renders all 3 nearby schools with names and distances", () => {
    render(
      <I18nProvider>
        <DetailDrawer
          selectedBlock={mockBlock}
          detail={null}
          comparison={mockComparison}
          isLoading={false}
          isComparisonLoading={false}
          isSaved={false}
          remainingLeaseMin={null}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    // Check that all 3 schools are displayed with their distances
    expect(screen.getByText("BEDOK PRIMARY SCHOOL")).toBeInTheDocument();
    expect(screen.getByText("250 m")).toBeInTheDocument();
    expect(screen.getByText("BEDOK GREEN PRIMARY SCHOOL")).toBeInTheDocument();
    expect(screen.getByText("450 m")).toBeInTheDocument();
    expect(screen.getByText("OPERA ESTATE PRIMARY SCHOOL")).toBeInTheDocument();
    expect(screen.getByText("600 m")).toBeInTheDocument();
  });

  it("shows loading state when comparison data is loading", () => {
    render(
      <I18nProvider>
        <DetailDrawer
          remainingLeaseMin={null}
          selectedBlock={mockBlock}
          detail={null}
          comparison={null}
          isLoading={false}
          isComparisonLoading={true}
          isSaved={false}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    // Check that loading skeletons are shown
    expect(screen.getByText("Nearby Amenities")).toBeInTheDocument();

    // Should show loading skeletons (animated divs)
    const loadingSkeletons = screen
      .getAllByRole("generic")
      .filter((el) => el.className.includes("animate-pulse"));
    expect(loadingSkeletons.length).toBeGreaterThan(0);
  });

  it("stays open for a selected address while the block summary is still loading", () => {
    render(
      <I18nProvider>
        <DetailDrawer
          selectedBlock={null}
          detail={null}
          comparison={null}
          isLoading={true}
          isComparisonLoading={true}
          isSaved={false}
          remainingLeaseMin={null}
          filters={{ ...DEFAULT_FILTERS, selectedAddressKey: "test-block" }}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    expect(screen.getByTestId("detail-drawer")).toBeInTheDocument();
    expect(screen.getByText(/Loading block details/)).toBeInTheDocument();
  });

  it("shows fallback message when comparison data is not available", () => {
    render(
      <I18nProvider>
        <DetailDrawer
          remainingLeaseMin={null}
          selectedBlock={mockBlock}
          detail={null}
          comparison={null}
          isLoading={false}
          isComparisonLoading={false}
          isSaved={false}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    // The remaining comparison surface is the actionable amenity context.
    expect(screen.getByText("Amenity comparison data not available yet.")).toBeInTheDocument();
  });

  it("renders similar blocks empty state when no candidates are available", () => {
    render(
      <I18nProvider>
        <DetailDrawer
          selectedBlock={mockBlock}
          detail={null}
          comparison={mockComparison}
          isLoading={false}
          isComparisonLoading={false}
          isSaved={false}
          remainingLeaseMin={null}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("Similar Blocks")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Nearby or comparable alternatives based on flat type, price, lease, and MRT access.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/no similar blocks found/i)).toBeInTheDocument();
  });

  it("renders similar block cards and selects a block when clicked", () => {
    const onSelectBlock = vi.fn();

    render(
      <I18nProvider>
        <DetailDrawer
          selectedBlock={mockBlock}
          detail={null}
          comparison={mockComparison}
          isLoading={false}
          isComparisonLoading={false}
          isSaved={false}
          remainingLeaseMin={null}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[mockBlock, similarBlock]}
          onSelectBlock={onSelectBlock}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "View block 102 BEDOK NTH AVE 4" }));
    expect(onSelectBlock).toHaveBeenCalledWith("similar-block");
  });

  it("shows copied feedback only after clipboard write succeeds", async () => {
    render(
      <I18nProvider>
        <DetailDrawer
          remainingLeaseMin={null}
          selectedBlock={mockBlock}
          detail={null}
          comparison={null}
          isLoading={false}
          isComparisonLoading={false}
          isSaved={false}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    const copyButton = screen.getByRole("button", { name: "Copy address to clipboard" });
    fireEvent.click(copyButton);

    expect(writeText).toHaveBeenCalledWith("101 BEDOK NTH AVE 4 Singapore");
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "Address copied to clipboard" })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByRole("button", { name: "Copy address to clipboard" })).toBeInTheDocument();
  });

  it("keeps copy feedback hidden when clipboard write fails", async () => {
    writeText.mockRejectedValueOnce(new Error("Clipboard blocked"));

    render(
      <I18nProvider>
        <DetailDrawer
          remainingLeaseMin={null}
          selectedBlock={mockBlock}
          detail={null}
          comparison={null}
          isLoading={false}
          isComparisonLoading={false}
          isSaved={false}
          onClose={() => {}}
          onToggleShortlist={() => {}}
          allBlocks={[]}
          onSelectBlock={() => {}}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy address to clipboard" }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith("101 BEDOK NTH AVE 4 Singapore");
    expect(
      screen.queryByRole("button", { name: "Address copied to clipboard" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy address to clipboard" })).toBeInTheDocument();
  });
});
