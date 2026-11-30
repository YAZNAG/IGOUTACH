<?php

declare(strict_types=1);

/**
 * Export générique d'un tableau d'écran : Excel ou PDF de ce que l'écran
 * montre, pour tout utilisateur connecté.
 */
it('exporte un tableau d ecran en Excel puis en PDF', function (): void {
    $user = grantUser(['customer.view']);
    $corps = [
        'title' => 'Crédits clients — novembre',
        'headings' => ['Client', 'Lieu', 'Total dû'],
        'rows' => [['Ahmed', 'DCH', '120,00 DH'], ['عقاقير بوعابد', 'peuguot-', '35,50 DH'], ['Ligne courte']],
    ];

    $xlsx = test()->actingAs($user)->post('/api/v1/exports/table', $corps + ['format' => 'xlsx']);
    $xlsx->assertOk();
    expect($xlsx->headers->get('content-disposition'))->toContain('IGOUTECH_Credits-clients-novembre_')
        ->and($xlsx->headers->get('content-disposition'))->toContain('.xlsx');

    $pdf = test()->actingAs($user)->post('/api/v1/exports/table', $corps + ['format' => 'pdf']);
    $pdf->assertOk();
    expect($pdf->headers->get('content-type'))->toContain('application/pdf')
        ->and(strlen((string) $pdf->getContent()))->toBeGreaterThan(1000);
});

it('refuse un export sans connexion, et un format inconnu', function (): void {
    test()->postJson('/api/v1/exports/table', ['title' => 'x', 'headings' => ['a'], 'rows' => [], 'format' => 'xlsx'])->assertUnauthorized();

    test()->actingAs(grantUser())->postJson('/api/v1/exports/table', ['title' => 'x', 'headings' => ['a'], 'rows' => [], 'format' => 'docx'])
        ->assertUnprocessable();
});
